// G12 F0, Task 11: the SUMO-equivalence runner (spec §7.3). It measures only: it runs both simulators on one shared demand
// specification, measures them with the Task 9 measures, and judges with the Task 10 statistics. No constant, rule form or
// threshold changes because of any output (Global Constraint "No fitting, no tuning"). New-file module: no existing module
// imports it, and it changes no engine behaviour. SUMO is run as a black box only (G28).
//
// Pipeline per seed (R8, R9, R10):
//   demandRealisation(spec, side, seed) -> trips. Poisson arrivals per flow from a SHA-256-keyed uniform on [side, seed, flow index, k]
//   (exponential gaps), the class from [side, seed, flow index, k, "class"], the speed factor from the R10 key. One spec feeds both
//   sides; the side and seed keys make the realisations disjoint (R9).
//   Junction: freewayScenario + CorridorWorld, frames -> junctionSamples. SUMO: exportSumoPlain + buildSumoNet (once per directory)
//   + sumoTrips/sumoVehicleTypes + sumoArgs, FCD -> sumoSamples. Both -> the same measures.
//
// Harness choices, flagged [選擇] (no spec or repo value gives them; each is the same on both sides):
//   - Entry speed. Every vehicle enters at its own desired speed, factor x limit, on both sides (Junction entry_speed_mps; SUMO
//     departSpeed, the same number). SUMO's default departSpeed 0 and Junction's default entry speed 0 would also agree, but would
//     start freeway traffic from standstill at the boundary.
//   - Drain horizon (SUMO runs to --end; Junction stops early once empty). Each run continues after the demand ends, so in-flight vehicles finish (Task 9: unfinished_required counts the
//     vehicles still in flight). The horizon is duration_s + span / (0.2 x limit): the map's station span covered at the lowest speed
//     factor R10 admits (the normc lower cut-off 0.2). A vehicle that waits for a transfer forever (R31) never leaves on either side,
//     so the horizon is a cap, not "until empty". Junction stops early once empty after its last arrival; SUMO runs to --end.
//     Vehicles still present at the cap are reported (`in_flight_at_end`).
//   - Departure time. A trip departs at tick floor(t / 0.1) + 1 (Junction, 0.1 s step; freewayScenario step_ns default) and at that
//     tick's time in SUMO (sumoArgs --step-length 0.1).
//   - Leader headway. closed_loop.leader_headway_s = 1 s and SUMO vType tau = the same 1 s (spec §7.3: τ equals the vType tau).
//     1 s is the engine default max(1, dt) at dt = 0.1 (research/corridor-world.mjs:260-261; docs/ankeng-moving-leader.md:7).
//   - SUMO departPos is left at its default; Junction's default entry front is the vehicle length (research/corridor-world.mjs:410-413).
//   - behaviour_legacy. This branch's CorridorWorld has no behaviour_legacy option (the G27 1b work is not merged), so every
//     SeedResult records null: the engine's only behaviour. A SeedResult carries nothing environment-dependent (no paths, no
//     times, no native flag), so Task 15 can hash JS against native.
import { createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { existsSync, readFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { promisify } from 'node:util';
import { CorridorWorld, corridorVehicleFootprint } from './corridor-world.mjs';
import { createCorridorFootprintAudit } from './corridor-footprint-audit.mjs';
import { createLaneNetwork } from './road-map.mjs';
import { resolveFreewayRules } from './freeway-rules.mjs';
import { buildFreewayTemplate, freewayScenario } from './freeway-template.mjs';
import { engineStations } from './freeway-geometry.mjs';
import { NETCONVERT_NONDEFAULTS, SUMO_CLASS, buildSumoNet, exportSumoPlain, sumoArgs, sumoTrips, sumoVehicleTypes } from './freeway-sumo-export.mjs';
import {
  Q4_POSITION_BASES, endLaneIds, failures, forcedChangeFailures, junctionSamples, laneLineCrossings, mergeFractions, missedExits, stationCounts, sumoSamples
} from './freeway-measures.mjs';
import { aaGate, congestedIntervals, createRng, judgeScenario, seedFor, seedSchedule } from './freeway-equivalence-stats.mjs';

const execFileAsync = promisify(execFile);

export const R4_MESSAGE = 'lane-varying class speed limits need engine support (D32, phase 2)'; // R4
export const SPEED_FACTOR_LABEL = '未擬合的 SUMO 預設，只用於對照，不用於 P8'; // R10, spec §3.3
export const NON_FINITE_NOTE = 'R-M1: a non-finite number (an unbounded U or N_q) is written as the string "Infinity", "-Infinity" or "NaN", '
  + 'never as JSON null; null means "no value" (for example a not_judged quantity).';
const END_MERGE_MESSAGE = 'end-merge entrances have no documented SUMO form (F-14:end-merge-no-sumo-form, R26); equivalence needs acceleration_lane dead-end';
const F01 = (id) => `required lane changes are car-only until F-01 (D42, phase 4): ${id}`; // R7

const STEP_S = 0.1; // sumoArgs --step-length 0.1; freewayScenario step_ns default 100_000_000
const STEP_NS = 100_000_000;
const PERIOD_S = 300; // spec §7.3 Q1/Q2: 5-minute intervals
const FOLLOWING = 'leader-braking-v1'; // spec §7.3
const LEADER_HEADWAY_S = 1; // research/corridor-world.mjs:260-261 default max(1, dt) at dt = 0.1; SUMO vType tau set equal (spec §7.3)
// R10: normc(1, dev_class, 0.2, 2), the passenger cut-offs (SUMO 車種文件:541-543), dev_class the vClass speedDev default
// (Vehicle_Type_Parameter_Defaults.md :40, :47, :71-73; provenance.md).
const FACTOR_MIN = 0.2;
const FACTOR_MAX = 2;
const SPEED_DEV = Object.freeze({ passenger: 0.1, motorcycle: 0.1, bus: 0.1, truck: 0.05, trailer: 0.05 });
const HIGHWAY_TELEPORT_KMH = 69; // R31: --time-to-teleport.highways applies to "a fast road (speed > 69km/h)" (sumo --save-template, 1.28.0)
const AA_PAIRS = 40; // spec §7.3
const AA_REQUIRED = 38; // spec §7.3 (>= 95% of 40)
const BOOTSTRAP_B = 1000; // spec §7.3 重抽 1,000 次
const BOOTSTRAP_RNG_SEED = 1; // bookkeeping: the resampling generator's seed, written to the report
const RUNS_PER_K = 1 + 2 * AA_PAIRS; // per side: K verdict seeds + 2 arms x 40 pairs x K A/A seeds = 81 K
const SUMO_VERDICT_BLOCK = 0; // R9
const JUNCTION_VERDICT_BLOCK = 1;
const sumoAaBlock = (p, a) => 2 + 2 * p + a;
const junctionAaBlock = (p, a) => 82 + 2 * p + a;
const QUANTITIES = ['Q1', 'Q2', 'Q3', 'Q4', 'Q5', 'Q6', 'Q7'];

const fail = (message) => { throw new Error(message); };
const bad = (message) => fail(`Invalid equivalence input: ${message}`);
const finite = (x) => typeof x === 'number' && Number.isFinite(x);
const isObj = (x) => x !== null && typeof x === 'object' && !Array.isArray(x);
const byCodePoint = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const round6 = (x) => Math.round(x * 1e6) / 1e6; // the exporter's number precision (freeway-sumo-export.mjs `num`)

// ---------------------------------------------------------------------------------------------------------------
// JSON with explicit non-finite numbers (R-M1).

export function encodeJson(value) {
  return `${JSON.stringify(value, (_key, v) => {
    if (typeof v === 'number' && !Number.isFinite(v)) return String(v);
    if (v instanceof Set) return [...v].sort((a, b) => (typeof a === 'number' && typeof b === 'number' ? a - b : byCodePoint(String(a), String(b))));
    if (v instanceof Map) return Object.fromEntries(v);
    return v;
  }, 2)}\n`;
}

// ---------------------------------------------------------------------------------------------------------------
// Seeded uniforms.

/** The first 53 bits of SHA-256(JSON.stringify(key)) / 2^53, with 0 replaced by 2^-53 (R10). */
function uniform(key) {
  const h = createHash('sha256').update(JSON.stringify(key)).digest();
  const u = Number(h.readBigUInt64BE(0) >> 11n) / 2 ** 53;
  return u === 0 ? 2 ** -53 : u;
}

/** R10: factor = 1 + dev z, z by Box-Muller from the key [side, seed, trip_id, "speed_factor", attempt, j], redrawn while outside [0.2, 2]. */
export function drawSpeedFactor(side, seed, trip_id, dev) {
  if (!(finite(dev) && dev >= 0)) bad('dev_class must be a non-negative number');
  for (let attempt = 0; ; attempt += 1) {
    const u0 = uniform([side, seed, trip_id, 'speed_factor', attempt, 0]);
    const u1 = uniform([side, seed, trip_id, 'speed_factor', attempt, 1]);
    const factor = 1 + dev * Math.sqrt(-2 * Math.log(u0)) * Math.cos(2 * Math.PI * u1);
    if (factor >= FACTOR_MIN && factor <= FACTOR_MAX) return { factor, attempts: attempt };
    if (attempt > 10_000) fail(`speed factor for ${trip_id}: no draw inside [${FACTOR_MIN}, ${FACTOR_MAX}] after 10000 attempts`);
  }
}

function devClass(type) {
  const vClass = SUMO_CLASS[type];
  if (vClass === undefined || !Object.hasOwn(SPEED_DEV, vClass)) fail(`${type} has no vClass speedDev default (R10)`);
  return SPEED_DEV[vClass];
}

// ---------------------------------------------------------------------------------------------------------------
// Validation.

function readSpec(spec) {
  if (!isObj(spec)) bad('spec must be an object');
  if (!(finite(spec.duration_s) && spec.duration_s > 0)) bad('spec.duration_s must be positive');
  if (!(finite(spec.speed_limit_mps) && spec.speed_limit_mps > 0)) bad('spec.speed_limit_mps must be positive (the one uniform limit, R10)');
  if (!Array.isArray(spec.flows) || spec.flows.length === 0) bad('spec.flows must be a non-empty array');
  spec.flows.forEach((f, i) => {
    if (!isObj(f)) bad(`flow ${i} must be an object`);
    if (Object.hasOwn(f, 'missed_exit_end_lane_id')) bad(`flow ${i}: equivalence arrivals never carry missed_exit_end_lane_id (R31)`);
    if (typeof f.entry_lane_id !== 'string' || typeof f.exit_lane_id !== 'string') bad(`flow ${i}: entry_lane_id and exit_lane_id are required`);
    if (!(finite(f.veh_per_h) && f.veh_per_h >= 0)) bad(`flow ${i}: veh_per_h must be a non-negative number`);
    if (!isObj(f.composition) || Object.keys(f.composition).length === 0) bad(`flow ${i}: composition must name at least one class`);
    const shares = Object.entries(f.composition);
    if (!shares.every(([cls, s]) => typeof cls === 'string' && finite(s) && s >= 0)) bad(`flow ${i}: composition shares must be non-negative numbers`);
    const total = shares.reduce((n, [, s]) => n + s, 0);
    if (Math.abs(total - 1) > 1e-9) bad(`flow ${i}: composition shares sum to ${total}, not 1`);
    for (const [cls] of shares) devClass(cls);
  });
  return spec;
}

const classesOf = (flow) => Object.entries(flow.composition).filter(([, s]) => s > 0).map(([c]) => c).sort(byCodePoint);

/** The one class limit of each class (R4); throws R4_MESSAGE when a class limit varies by lane. */
function classLimits(template) {
  const out = new Map();
  if (template.rules.class_speed_limits !== 'map') return out;
  for (const entry of template.layers?.class_speed_limits ?? []) {
    const cls = entry.vehicle_class;
    const lanes = template.map.lanes.filter((l) => l.allowed_types.includes(cls)).map((l) => l.id).sort(byCodePoint);
    const covered = [...new Set(entry.lane_ids ?? [])].sort(byCodePoint);
    if (out.has(cls) && out.get(cls) !== entry.speed_mps) fail(`${R4_MESSAGE}: ${cls} has limits ${out.get(cls)} and ${entry.speed_mps}`);
    if (covered.join() !== lanes.join()) fail(`${R4_MESSAGE}: the ${cls} limit covers ${covered.join(', ')}, not every ${cls} lane`);
    out.set(cls, entry.speed_mps);
  }
  return out;
}

/**
 * Checks that a built template and a demand spec can be compared (R4, R7, R26, R31, F0-T7f, A-1). Throws on the first problem.
 */
export function validateEquivalence(template, spec) {
  if (!isObj(template) || !isObj(template.map) || !isObj(template.lowering) || !isObj(template.rules)) bad('template must come from buildFreewayTemplate');
  if (template.lowering.equivalence !== true) bad('template must be built with { equivalence: true } (R10, R31)');
  if (template.rules.acceleration_lane === 'end-merge' && template.lowering.entrances.length > 0) fail(END_MERGE_MESSAGE);
  if (template.check?.buildable !== true) {
    bad(`template is not buildable (F0-T7f): ${JSON.stringify(template.check?.unbuildable_reasons ?? template.check?.buildable)}`);
  }
  readSpec(spec);
  for (const [cls, v] of classLimits(template)) {
    if (v > spec.speed_limit_mps) {
      fail(`class speed limit of ${cls} (${v} m/s) is above the uniform limit ${spec.speed_limit_mps} m/s; SUMO's <restriction> may replace the edge speed rather than take the minimum (F0-T11c)`);
    }
  }
  const lanes = new Map(template.map.lanes.map((l) => [l.id, l]));
  for (const l of lanes.keys()) if (l.includes('_')) bad(`lane id ${l} contains "_", which SUMO lane ids use as the edge separator`);
  const net = createLaneNetwork(template.map);
  spec.flows.forEach((f, i) => {
    for (const id of [f.entry_lane_id, f.exit_lane_id]) if (!lanes.has(id)) bad(`flow ${i}: unknown lane ${id}`);
    for (const cls of classesOf(f)) {
      for (const id of [f.entry_lane_id, f.exit_lane_id]) if (!lanes.get(id).allowed_types.includes(cls)) bad(`flow ${i}: ${cls} is not allowed on ${id}`);
      if (cls !== 'car' && !net.findRoute(f.entry_lane_id, f.exit_lane_id, cls)) fail(F01(`flow-${i}`));
    }
  });
  return true;
}

// ---------------------------------------------------------------------------------------------------------------
// Demand.

/**
 * One realisation of the shared demand spec for (side, seed) (R9, R10). Trips are sorted by tick, then id. `template`, when given,
 * is validated against the spec first (the runner always passes it).
 */
export function demandRealisation(spec, side, seed, { template } = {}) {
  if (side !== 'junction' && side !== 'sumo') bad(`side must be "junction" or "sumo", not ${side}`);
  if (!(Number.isInteger(seed) && seed >= 0 && seed <= 2 ** 31 - 1)) bad('seed must be an integer in 0..2147483647');
  if (template !== undefined) validateEquivalence(template, spec);
  else readSpec(spec);
  const trips = [];
  spec.flows.forEach((f, i) => {
    if (f.veh_per_h === 0) return;
    const rate = f.veh_per_h / 3600;
    const classes = Object.entries(f.composition).sort(([a], [b]) => byCodePoint(a, b));
    let t = 0;
    for (let k = 0; ; k += 1) {
      t += -Math.log(uniform([side, seed, i, k])) / rate;
      if (t >= spec.duration_s) break;
      const uc = uniform([side, seed, i, k, 'class']);
      let acc = 0;
      let type = classes.filter(([, s]) => s > 0).at(-1)[0];
      for (const [cls, share] of classes) {
        acc += share;
        if (share > 0 && uc < acc) { type = cls; break; }
      }
      const id = `f${i}-${k}`;
      const dev = devClass(type);
      const { factor, attempts } = drawSpeedFactor(side, seed, id, dev);
      trips.push({ id, flow_index: i, k, type, depart_s: t, tick: Math.floor(t / STEP_S) + 1, start_lane_id: f.entry_lane_id, end_lane_id: f.exit_lane_id,
        speed_factor: factor, speed_factor_attempts: attempts, dev_class: dev, speed_factor_label: SPEED_FACTOR_LABEL });
    }
  });
  return trips.sort((a, b) => a.tick - b.tick || byCodePoint(a.id, b.id));
}

// The desired speed: factor x min(lane limit, class limit) (R4, R10). The SUMO side gets the same number through speedFactor.
const limitFor = (limits, spec, type) => Math.min(spec.speed_limit_mps, limits.get(type) ?? Infinity);

function horizonS(template, spec, limits) {
  const starts = template.map.lanes.map((l) => l.reference_s_m[0]);
  const ends = template.map.lanes.map((l) => l.reference_s_m[1]);
  const span = Math.max(...ends) - Math.min(...starts);
  const slowest = FACTOR_MIN * Math.min(spec.speed_limit_mps, ...limits.values());
  return Math.ceil((spec.duration_s + span / slowest) / STEP_S) * STEP_S;
}

// ---------------------------------------------------------------------------------------------------------------
// Per-side inputs from one realisation. Both functions take the same trip list, so a test can compare the two sides row by row.

/**
 * The CorridorWorld arrivals for `trips` (demandRealisation output): desired and entry speed factor x limit (harness choice entry-speed). The
 * factor is the one SUMO reads, at the exporter's 1e-6 precision, so both sides drive the same factor.
 */
export function junctionArrivals(template, spec, trips) {
  const limits = classLimits(template);
  return trips.map((t) => {
    const v = round6(t.speed_factor) * limitFor(limits, spec, t.type);
    return { id: t.id, tick: t.tick, type: t.type, start_lane_id: t.start_lane_id, end_lane_id: t.end_lane_id, desired_mps: v, entry_speed_mps: v };
  });
}

const edgeOf = (sumoLaneId) => sumoLaneId.split('_')[0]; // the same split as endLaneIds (freeway-measures.mjs)
function laneRows(plain, laneId) {
  const rows = plain.lane_table.filter((r) => r.junction_lane_id === laneId).sort((a, b) => a.from_m - b.from_m);
  if (rows.length === 0) fail(`lane ${laneId} has no SUMO lane (lane_table)`);
  return rows;
}

/**
 * The SUMO trip rows for `trips` (sumoTrips input) and the measures' trip records, whose end set is every Junction lane of the destination
 * edge (endLaneIds, M-R1). speedFactor is written to 1e-6 (the exporter's precision); the depart speed is that factor times the limit, floored
 * to 1e-6, so it never exceeds the speed SUMO derives from the written factor and edge speed.
 */
export function sumoTripRows(template, spec, trips, plain) {
  const limits = classLimits(template);
  const rows = trips.map((t) => {
    const from = laneRows(plain, t.start_lane_id)[0].sumo_lane_id;
    const to = laneRows(plain, t.end_lane_id).at(-1).sumo_lane_id;
    const factor = round6(t.speed_factor);
    return { id: t.id, type: t.type, depart_s: t.tick * STEP_S, from_edge: edgeOf(from), to_edge: edgeOf(to), speedFactor: factor,
      depart_lane: Number(from.slice(from.lastIndexOf('_') + 1)), depart_speed_mps: Math.floor(factor * round6(limitFor(limits, spec, t.type)) * 1e6) / 1e6 };
  });
  return { rows, measure_trips: rows.map((r, n) => ({ id: r.id, start_lane_id: trips[n].start_lane_id, end_lane_ids: endLaneIds(plain.lane_table, r.to_edge) })) };
}

// ---------------------------------------------------------------------------------------------------------------
// Reference stations of lane points, and the netconvert-freed lane pieces (F0-T8f, F0-T11e).

const frames = new WeakMap();
function referenceFrame(template) {
  if (frames.has(template)) return frames.get(template);
  const byId = new Map(template.map.lanes.map((l) => [l.id, l]));
  const base = byId.get('through-0');
  if (!base) bad('the template has no through-0 lane');
  // G12 F1 Task 15: where an f1 option lane cuts through-0 at a nose (F1-R9), the reference continues over the `through-0.x<id>` pieces that follow it by
  // successors (as freeway-measures.mjs referenceFrame and the exporter read it). An F0 template has no such piece, so its chain is through-0 alone.
  const chain = [base];
  for (let l = base; l; ) {
    l = l.successors.map((id) => byId.get(id)).find((n) => n?.element_role === 'through' && n.id.startsWith('through-0.x'));
    if (l) chain.push(l);
  }
  const R = [];
  for (const l of chain) {
    const st = engineStations(l.centerline_m).map((x) => l.reference_s_m[0] + x);
    R.push(...(R.length > 0 && Math.abs(R.at(-1) - st[0]) <= 1e-4 ? st.slice(1) : st));
  }
  const lanes = new Map();
  for (const l of template.map.lanes) {
    const st = engineStations(l.centerline_m);
    const ia = R.findIndex((r) => Math.abs(r - l.reference_s_m[0]) <= 1e-4);
    if (ia < 0 || ia + st.length - 1 >= R.length) fail(`internal: lane ${l.id} is not a run of reference vertices`);
    lanes.set(l.id, { st, ia });
  }
  const frame = { R, lanes };
  frames.set(template, frame);
  return frame;
}
/** The reference station of lane-local station x on lane `id` (the template's vertex-index mapping, F0-T3a). */
function referenceOf(template, id, x) {
  const { R, lanes } = referenceFrame(template);
  const { st, ia } = lanes.get(id);
  if (x <= 0) return R[ia];
  if (x >= st.at(-1)) return R[ia + st.length - 1];
  let j = 0;
  while (st[j + 1] < x) j += 1;
  return R[ia + j] + ((x - st[j]) / (st[j + 1] - st[j])) * (R[ia + j + 1] - R[ia + j]);
}

/**
 * The lane pieces netconvert freed, as { sumo_lane_id, attribute, junction_lane_id, from_m, to_m (lane-local), ref_from_m, ref_to_m }.
 * `pairs` are deadEndLcPairs output; `plain` the exportSumoPlain output of the same template (its lane_table).
 */
export function freedPieces(template, plain, pairs) {
  return pairs.map((p) => {
    const row = plain.lane_table.find((r) => r.sumo_lane_id === p.sumo_lane_id);
    if (!row) fail(`netconvert freed ${p.sumo_lane_id}, which has no lane_table row`);
    return { ...p, junction_lane_id: row.junction_lane_id, from_m: row.from_m, to_m: row.to_m,
      ref_from_m: referenceOf(template, row.junction_lane_id, row.from_m), ref_to_m: referenceOf(template, row.junction_lane_id, row.to_m) };
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Measurement, the same on both sides.

const reachable = (template, start, ends) => {
  const lanes = new Map(template.map.lanes.map((l) => [l.id, l]));
  const seen = new Set([start]);
  const queue = [start];
  while (queue.length > 0) {
    const at = queue.shift();
    if (ends.has(at)) return true;
    for (const n of lanes.get(at)?.successors ?? []) if (!seen.has(n)) { seen.add(n); queue.push(n); }
  }
  return false;
};

/**
 * Turns one side's samples into a SeedResult body. The same rules on both sides:
 *  - every lane-line crossing is kept; one that lies in a netconvert-freed piece (either lane is the piece's lane and the crossing's
 *    reference station is inside the piece) carries `freed: true`, which Q4 skips and Q3 keeps (F0-T11e amended);
 *  - one merge fraction per vehicle, from its last crossing out of an acceleration lane, when it never crosses back in (F0-T11e); a merge
 *    whose last crossing is freed is dropped from Q5 and counted in `freed_merges` (F0-T15b, as Q4 drops the crossing);
 *  - `keep_right.unserved_zone_changes` counts crossings, inside a zone, by vehicles that need no required transfer (an end lane is
 *    reachable by successors) where Junction offers that vehicle no discretionary change: the zone is not a slower-leader zone of its type.
 *    The end set is `keep_right_end_lane_ids` when a trip has one (Junction: every lane of the SUMO end edge, r-m5), else `end_lane_ids`.
 *    Report-only (F0-T11f).
 * `q4_position_basis` (F1-R14) goes to laneLineCrossings. The default "lane_s" writes nothing new; "reference_station" adds
 * `reference_s_m` to every crossing and records the basis in the result. The F0 CLI never passes it.
 */
export function measureSamples(samples, template, trips, { side, seed, freed_pieces = [], q4_position_basis = 'lane_s' } = {}) {
  const zoneById = new Map((template.map.lane_change_zones ?? []).map((z) => [z.id, z]));
  const accel = new Set(template.map.lanes.filter((l) => l.element_role === 'acceleration' || l.element_role === 'ramp_acceleration').map((l) => l.id));
  const tripOf = new Map(trips.map((t) => [t.id, t]));
  const typeOf = new Map(samples.map((x) => [x.id, x.type]));
  const isFreed = (c) => freed_pieces.some((p) => {
    if (c.from_lane !== p.junction_lane_id && c.to_lane !== p.junction_lane_id) return false;
    const S = referenceOf(template, c.from_lane, c.s_m);
    return S >= Math.min(p.ref_from_m, p.ref_to_m) - 1e-6 && S <= Math.max(p.ref_from_m, p.ref_to_m) + 1e-6;
  });
  const crossings = laneLineCrossings(samples, template, { q4_position_basis }).map((c) => (isFreed(c) ? { ...c, freed: true } : c));
  const lastAccel = new Map();
  for (const c of crossings) if (accel.has(c.from_lane) || accel.has(c.to_lane)) lastAccel.set(c.id, c);
  const merge_fractions = [];
  let freed_merges = 0;
  for (const c of [...lastAccel.values()].sort((a, b) => a.t_s - b.t_s || byCodePoint(a.id, b.id))) {
    if (!accel.has(c.from_lane)) continue; // its last acceleration-lane crossing went back in
    if (c.freed === true) { freed_merges += 1; continue; } // F0-T15b: a merge in a netconvert-freed piece is the structural gap, not Q5
    const [fraction] = mergeFractions([c], template);
    if (fraction !== undefined) merge_fractions.push({ fraction, t_s: c.t_s });
  }
  let unserved = 0;
  for (const c of crossings) {
    const trip = tripOf.get(c.id);
    if (!trip || c.zone_interval_id === null) continue;
    // A vehicle with a required transfer. The end set is the SUMO edge's on both sides (keep_right_end_lane_ids on Junction, r-m5).
    if (!reachable(template, trip.start_lane_id, new Set(trip.keep_right_end_lane_ids ?? trip.end_lane_ids))) continue;
    const z = zoneById.get(c.zone_interval_id);
    if (z?.trigger === 'slower-leader' && z.allowed_types.includes(typeOf.get(c.id))) continue;
    unserved += 1;
  }
  return {
    seed, side, period_s: PERIOD_S,
    trips: trips.length,
    station_counts: stationCounts(samples, template, { period_s: PERIOD_S }),
    crossings,
    merge_fractions,
    missed_exits: missedExits(samples, template, trips),
    forced_change_failures: forcedChangeFailures(samples, template, trips),
    null_zone_crossings: crossings.filter((c) => c.zone_interval_id === null).length,
    freed_crossings: crossings.filter((c) => c.freed === true).length,
    freed_merges,
    accel_crossings: crossings.filter((c) => accel.has(c.from_lane) || accel.has(c.to_lane)).length,
    keep_right: { unserved_zone_changes: unserved },
    freed_pieces: freed_pieces.map((p) => ({ ...p })),
    not_inserted: trips.filter((t) => !typeOf.has(t.id)).length,
    ...(q4_position_basis !== 'lane_s' && { q4_position_basis })
  };
}

/** The Junction collision audit: every footprint overlap, same lane included (SUMO counts every collision; I-3). */
export function createJunctionAudit() {
  return createCorridorFootprintAudit({ includeSameSection: true });
}

/** Parses SUMO --statistic-output: running + waiting at the end (in flight), or null when the element is missing. */
export function sumoInFlight(statsXml) {
  const attr = (name) => {
    const m = statsXml.match(new RegExp(`<vehicles\\s[^>]*\\b${name}="(\\d+)"`));
    return m ? Number(m[1]) : null;
  };
  const running = attr('running');
  const waiting = attr('waiting');
  return running === null || waiting === null ? null : running + waiting;
}

/**
 * Insertion from SUMO --tripinfo-output: vehicles inserted late (departDelay > 0), below the requested speed, or at 0 m/s, and the largest
 * departDelay in seconds (m-7, F0-T11h). The same four counts as the Junction side.
 */
export function sumoInsertion(tripinfoXml, rows) {
  const requested = new Map(rows.map((r) => [r.id, r.depart_speed_mps]));
  let delayed = 0;
  let slowed = 0;
  let zero_speed = 0;
  let max_delay_s = 0;
  for (const m of tripinfoXml.matchAll(/<tripinfo\s([^>]*?)\/?>/g)) {
    const a = Object.fromEntries([...m[1].matchAll(/([\w:.-]+)="([^"]*)"/g)].map((x) => [x[1], x[2]]));
    const delay = Number(a.departDelay);
    if (delay > 0) delayed += 1;
    if (delay > max_delay_s) max_delay_s = delay;
    if (requested.has(a.id) && Number(a.departSpeed) < requested.get(a.id) - 1e-6) slowed += 1;
    if (a.departSpeed !== undefined && Number(a.departSpeed) <= 1e-6) zero_speed += 1;
  }
  return { delayed, slowed, zero_speed, max_delay_s,
    note: 'tripinfo is written for vehicles that arrived; vehicles still in flight at the cap are not included' };
}

/**
 * The Junction measures' trip records: the one Junction end lane for the measures (M-R1), and `keep_right_end_lane_ids`, every Junction lane
 * of the SUMO end edge (sumoTripRows), so the keep-right count classifies a trip the same way on both sides (r-m5).
 */
export function junctionMeasureTrips(template, spec, trips) {
  const plain = exportSumoPlain(template, { uniform_speed_limit_mps: spec.speed_limit_mps });
  const edgeSets = sumoTripRows(template, spec, trips, plain).measure_trips;
  return trips.map((t, n) => ({ id: t.id, start_lane_id: t.start_lane_id, end_lane_ids: [t.end_lane_id], keep_right_end_lane_ids: edgeSets[n].end_lane_ids }));
}

/** One Junction seed: CorridorWorld on this side's demand realisation, measured by measureSamples. `freed_pieces` from freedPieces. */
export function runJunctionSeed(template, spec, seed, { freed_pieces = [], q4_position_basis = 'lane_s' } = {}) {
  validateEquivalence(template, spec);
  const limits = classLimits(template);
  const trips = demandRealisation(spec, 'junction', seed, { template });
  const horizon = horizonS(template, spec, limits);
  const duration_ticks = Math.round(horizon / STEP_S);
  const arrivals = junctionArrivals(template, spec, trips);
  const scenario = freewayScenario(template, { arrivals, duration_ticks, step_ns: STEP_NS, seed,
    closed_loop: { following: FOLLOWING, leader_headway_s: LEADER_HEADWAY_S } });
  // F0-T11h: the engine may admit below the requested speed, down to 0 m/s after a delay; counted here, the rule is not changed.
  const insertion = { delayed: 0, slowed: 0, zero_speed: 0, max_delay_s: 0 };
  const world = new CorridorWorld({ onAdmission: ({ tick, request_tick, requested_mps, admitted_mps }) => {
    if (tick > request_tick) insertion.delayed += 1;
    insertion.max_delay_s = Math.max(insertion.max_delay_s, Math.round((tick - request_tick) * STEP_S * 1e6) / 1e6);
    if (admitted_mps < requested_mps - 1e-6) insertion.slowed += 1;
    if (admitted_mps <= 1e-6) insertion.zero_speed += 1;
  } });
  world.reset(scenario);
  const audit = createJunctionAudit();
  const samples = [];
  const events = [];
  const lastTick = trips.reduce((m, t) => Math.max(m, t.tick), 0);
  let frame;
  let inFlight = 0;
  let steps = 0;
  do {
    frame = world.step();
    steps += 1;
    for (const x of junctionSamples([frame], STEP_S)) samples.push(x);
    audit.step(frame.observation.agents);
    for (const e of frame.events) events.push(e);
    inFlight = frame.observation.agents.length + Object.values(frame.observation.pending ?? {}).reduce((n, x) => n + x, 0);
  } while (!frame.done && !(frame.observation.tick > lastTick && inFlight === 0));
  const auditResult = audit.result();
  if (auditResult.frames_checked !== steps) fail(`internal: the collision audit checked ${auditResult.frames_checked} of ${steps} frames`);
  return {
    ...measureSamples(samples, template, junctionMeasureTrips(template, spec, trips), { side: 'junction', seed, freed_pieces, q4_position_basis }),
    failures: failures({ junctionEvents: events, footprintAudit: auditResult }),
    audit_frames: auditResult.frames_checked,
    insertion,
    horizon_s: horizon, end_s: frame.observation.tick * STEP_S, in_flight_at_end: inFlight,
    behaviour_legacy: null
  };
}

// ---------------------------------------------------------------------------------------------------------------
// SUMO.

/** The freed (lane, attribute) pairs that netconvert reports in netconvert.log (F0-T8f), each once, in log order. */
export function deadEndLcPairs(logText) {
  if (typeof logText !== 'string') bad('netconvert log must be a string');
  const out = [];
  const seen = new Set();
  for (const m of logText.matchAll(/Ignoring (change\w+) prohibition for '([^']+)' to avoid dead-end/g)) {
    const key = `${m[2]}|${m[1]}`;
    if (seen.has(key)) continue;
    seen.add(key);
    out.push({ sumo_lane_id: m[2], attribute: m[1] });
  }
  return out;
}

/** Exports the template and builds the SUMO net into `dir` once; returns { net, plain, log, freed_pieces }. */
export async function buildEquivalenceNet(template, spec, { netconvert, dir } = {}) {
  validateEquivalence(template, spec);
  const plain = exportSumoPlain(template, { uniform_speed_limit_mps: spec.speed_limit_mps });
  const net = await buildSumoNet({ netconvert, dir, plain });
  const log = await readFile(join(dir, 'netconvert.log'), 'utf8');
  return { net, plain, log, freed_pieces: freedPieces(template, plain, deadEndLcPairs(log)) };
}

/** One SUMO seed on this side's demand realisation. The net is built in `dir/net` unless `net` (buildEquivalenceNet) is passed. */
export async function runSumoSeed(template, spec, seed, { sumo, netconvert, dir, sumo_overtake_right, net: built, keep_files = false, q4_position_basis = 'lane_s' } = {}) {
  if (typeof sumo_overtake_right !== 'boolean') fail('sumo_overtake_right is required (G12F0-N1)');
  validateEquivalence(template, spec);
  if (typeof sumo !== 'string' || sumo === '') bad('sumo path is required');
  if (typeof dir !== 'string' || dir === '') bad('dir is required');
  const netInfo = built ?? await buildEquivalenceNet(template, spec, { netconvert, dir: join(dir, 'net') });
  const { plain } = netInfo;
  const limits = classLimits(template);
  const trips = demandRealisation(spec, 'sumo', seed, { template });
  const horizon = horizonS(template, spec, limits);
  const { rows, measure_trips } = sumoTripRows(template, spec, trips, plain);
  const classes = [...new Set(spec.flows.flatMap(classesOf))].sort(byCodePoint);
  const run = join(dir, `seed-${seed}`);
  await mkdir(run, { recursive: true });
  const files = { types: join(run, 'types.rou.xml'), trips: join(run, 'trips.rou.xml'), fcd: join(run, 'fcd.xml'), collisions: join(run, 'collisions.xml'),
    statistics: join(run, 'stats.xml'), tripinfo: join(run, 'tripinfo.xml') };
  await writeFile(files.types, sumoVehicleTypes(classes, { tau_s: LEADER_HEADWAY_S, max_speed_mps: 2 * spec.speed_limit_mps })); // M-7: maxSpeed = 2 x limit (R10)
  await writeFile(files.trips, sumoTrips(rows));
  const args = [...sumoArgs({ net: netInfo.net, routes: `${files.types},${files.trips}`, seed, end_s: horizon, fcd: files.fcd, collisions: files.collisions,
    statistics: files.statistics, sumo_overtake_right }), '--tripinfo-output', files.tripinfo]; // an output only (m-7); it changes no behaviour
  try {
    await execFileAsync(sumo, args, { maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    fail(`sumo failed for seed ${seed}: ${e.stderr || e.message}`);
  }
  const fcdXml = await readFile(files.fcd, 'utf8');
  const stats = await readFile(files.statistics, 'utf8');
  const collisionsXml = await readFile(files.collisions, 'utf8');
  const tripinfo = await readFile(files.tripinfo, 'utf8');
  const lengths = Object.fromEntries(classes.map((c) => [c, corridorVehicleFootprint(c).length_m]));
  const samples = sumoSamples(fcdXml, lengths, { lane_table: plain.lane_table });
  const lastT = samples.reduce((m, x) => Math.max(m, x.t_s), 0);
  const result = {
    ...measureSamples(samples, template, measure_trips, { side: 'sumo', seed, freed_pieces: netInfo.freed_pieces ?? [], q4_position_basis }),
    failures: failures({ sumoCollisionXml: collisionsXml, sumoTeleports: stats }),
    insertion: sumoInsertion(tripinfo, rows),
    horizon_s: horizon, end_s: Math.round(lastT / STEP_S) * STEP_S, in_flight_at_end: sumoInFlight(stats),
    behaviour_legacy: null
  };
  if (!keep_files) await rm(files.fcd, { force: true });
  return result;
}

// ---------------------------------------------------------------------------------------------------------------
// Report parts.

const SUMO_DEFAULTS_KEPT = Object.freeze([
  { attribute: 'lcKeepRight', value: 1.0, source: 'Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:966 (v1_28_0)', ruling: 'R5' },
  { attribute: 'lcSpeedGainRight', value: 0.1, source: 'Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md:972 (v1_28_0)', ruling: 'R5' }
]);

// SUMO option defaults are from `sumo --save-template` (1.28.0, black-box; .verification/g12-f0/sumo-template.cfg); trip and vType
// attribute defaults from Definition_of_Vehicles,_Vehicle_Types,_and_Routes.md (v1_28_0; provenance.md).
function sumoNondefaults(overtakeRight) {
  const list = [
    { option: '--step-length 0.1', default: '1', source: 'sumo --save-template 1.28.0', reason: 'the Junction step (freewayScenario step_ns 100 ms)' },
    { option: '--lanechange.duration 3', default: '0', source: 'sumo --save-template 1.28.0', reason: 'spec §7.3: Junction changes lanes continuously over about 3 s' },
    { option: '--time-to-teleport -1', default: '300', source: 'sumo --save-template 1.28.0', reason: 'R31: no teleport; any teleport voids the run (invalid_sumo_run)' },
    { option: '--collision.action warn', default: 'teleport', source: 'sumo --save-template 1.28.0', reason: 'collisions are counted (Q7, invalid_sumo_run), not removed' },
    { option: '--precision 6', default: '2', source: 'sumo --save-template 1.28.0', reason: 'the FCD x,y resolution every measure reads' },
    { option: '--tripinfo-output <file>', default: 'none (no output)', source: 'sumo --save-template 1.28.0', reason: 'an output only: insertion delays and depart speeds (m-7)' },
    { option: 'trip departSpeed = factor x limit', default: '0', source: 'provenance.md (Definition_of_Vehicles... departSpeed)', reason: 'harness choice entry-speed: the same entry speed as Junction' },
    { option: 'trip departLane = the start lane index', default: 'first', source: 'provenance.md (Definition_of_Vehicles... departLane)', reason: 'the same start lane as the Junction arrival' },
    { option: 'trip speedFactor = the R10 draw', default: 'the vType speedFactor distribution', source: 'provenance.md (Definition_of_Vehicles... speedFactor)', reason: 'R10: one shared factor distribution, drawn by the runner' },
    { option: 'vType sigma 0', default: null, source: 'spec §7.3 (sigma 0) [選擇]; the default value is not quoted in provenance.md', reason: 'Junction leader-braking-v1 is deterministic' },
    { option: 'vType maxSpeed = 2 x limit', default: 'the vClass maxSpeed', source: 'Vehicle_Type_Parameter_Defaults.md (provenance.md)', reason: 'R10: the normc upper cut-off, so no drawn factor is truncated (M-7)' },
    { option: 'vType accel/decel/emergencyDecel/apparentDecel/length/width/minGap from the Junction profiles', default: 'the vClass defaults', source: 'sumoVehicleTypes (Task 8)', reason: 'the same vehicles on both sides' }
  ];
  if (overtakeRight !== false) list.push({ option: `--lanechange.overtake-right ${overtakeRight}`, default: 'false', source: 'sumo --save-template 1.28.0', reason: 'G12F0-N1 (R5): SUMO matches Junction "allowed"' });
  return list;
}

const ADMISSION_GAP = 'engine:insertion-admission';
function structuralGaps(template, spec, freedList) {
  const gaps = [{ id: ADMISSION_GAP, ruling: 'F0-T11h', note: 'Entrance admission differs by engine: Junction admits a blocked vehicle below its requested '
    + 'speed, down to 0 m/s after a delay; SUMO delays the insertion and keeps the speed. Per side: slowed (admitted below the requested speed), '
    + 'zero_speed (admitted at 0 m/s), delayed (admitted after the requested time) and max_delay_s. It biases upstream Q1/Q2. Report-only: not judged, '
    + 'not tuned (the engine admission rule is outside F0).', junction: null, sumo: null }];
  const { lowering, rules, map, layout } = template;
  const zones = map.lane_change_zones ?? [];
  if (rules.weave_connection === 'sumo-two-lane' && lowering.exits.length > 0) {
    gaps.push({ id: 'F-19:lane1-exit-connection', ruling: 'R6, G12F0-N2', note: 'SUMO reaches the off-ramp from the two outermost lanes with lane-0 priority; Junction has no lane-rank priority (D36, phase 3).' });
  }
  if (lowering.entrances.length > 0) {
    gaps.push({ id: 'F-14:end-merge-no-sumo-form', ruling: 'R26', note: 'Junction\'s default end-merge entrance has no SUMO form; this template uses acceleration_lane dead-end on both sides.' });
  }
  if (zones.length > 0) {
    // R5 and F0-T11f: SUMO's keep-right acts wherever a lane allows the change, required zones included, and on vehicles a zone does not serve.
    gaps.push({ id: 'F-05:keep-right-not-built', ruling: 'R5, F0-T11f', note: 'SUMO LC2013 keeps lcKeepRight 1.0 and lcSpeedGainRight 0.1 active; Junction has no '
      + 'voluntary keep-right (F-05, D75). unserved_zone_changes counts, per side, changes inside a zone by vehicles with no required transfer where Junction '
      + 'offers them no discretionary change. Report-only, not judged.', unserved_zone_changes: null });
  }
  const noseOf = new Map((layout?.elements ?? []).map((e) => [e.id, e.stations?.nose_m]));
  const lane = new Map(map.lanes.map((l) => [l.id, l]));
  if (lowering.exits.some((x) => lane.get(x.lane0_lane_id)?.reference_s_m[1] > (noseOf.get(x.id) ?? Infinity))) {
    gaps.push({ id: 'G12-D8:missed-exit-continuation', ruling: 'R31, F0-T7e', note: 'Equivalence arrivals carry no missed_exit_end_lane_id: both sides wait for the transfer (Junction at its hold point, SUMO on its wrong lane).' });
  }
  if (lowering.entrances.length > 0 || lowering.exits.length > 0) {
    gaps.push({ id: 'G12-F0:uniform-limit-in-equivalence', ruling: 'R10', note: `Every lane, ramps included, runs at the one uniform limit ${spec.speed_limit_mps} m/s; ramp limits are not modelled in equivalence.` });
  }
  if (spec.speed_limit_mps * 3.6 > HIGHWAY_TELEPORT_KMH) {
    gaps.push({ id: 'sumo:time-to-teleport.highways-unverified', ruling: 'R31', note: '--time-to-teleport.highways defaults to 0 and applies above 69 km/h; the meaning of 0 is undocumented. Any teleport voids the run.' });
  }
  if (freedList.length > 0) {
    gaps.push({ id: 'netconvert:dead-end-lc-prohibition', ruling: 'F0-T8f, F0-T11e', note: 'netconvert dropped these lane-change prohibitions "to avoid dead-end"; '
      + 'SUMO may change lanes there, where Junction has no zone. Crossings inside these pieces carry freed: true on both sides: Q4 skips them, Q3 keeps them, and Q5 drops a merge whose '
      + 'last crossing is freed (F0-T15b), counted per side in freed_merges.',
      freed: freedList.map((p) => ({ sumo_lane_id: p.sumo_lane_id, attribute: p.attribute, junction_lane_id: p.junction_lane_id })), freed_crossings: null, freed_merges: null });
  }
  return gaps;
}

const REALISM_GAPS = Object.freeze([{ id: 'F-06:overtake_only-return', ruling: 'R3', note: '「只可為超車暫時使用」 lowers to allowed on both sides; the return obligation is F-06 behaviour (D42, phase 4).' }]);
const INTERPRETATIONS = Object.freeze([
  { id: 'R9', note: '「需求、種子、車種組成相同」 is read as identical distributions with disjoint seeds (seedFor(block, i) = 1 + 162 i + block), not the same vehicles.' },
  { id: 'R15', note: 'N_min per quantity on the judged statistic with e = c_q from the first 4 SUMO block-0 seeds; K_start = max(4, ceil N_min), K_max = max(K_start, ceil 2 N_min); undecidable_budget when the plan exceeds max_runs.' },
  { id: 'R16', note: 'Congested intervals (seed-averaged, flow-weighted SUMO mean speed below 40 km/h) from SUMO block 0 alone, fixed per K before the bootstrap, shared by both A/A gates and the judgement.' }
]);
const HARNESS_CHOICES = Object.freeze([
  { id: 'entry-speed', tag: '[選擇]', note: 'Every vehicle enters at its desired speed (factor x limit), the same number on both sides.' },
  { id: 'drain-horizon', tag: '[選擇]', note: 'Runs continue to duration_s + span / (0.2 x limit) (the R10 lower cut-off); Junction stops early when empty; SUMO runs to --end; vehicles left are in_flight_at_end.' },
  { id: 'junction-collision-audit', tag: 'I-3', note: 'The Junction footprint audit counts same-lane overlaps too (includeSameSection: true), as SUMO counts every collision.' },
  { id: 'one-merge-per-vehicle', tag: 'F0-T11e', note: 'Q5 takes one fraction per vehicle: its last crossing out of the acceleration lane, when it never crosses back in.' },
  { id: 'freed-pieces', tag: 'F0-T11e, F0-T15b', note: 'Crossings in netconvert-freed pieces carry freed: true on both sides; Q4 skips them and Q3 keeps them; Q5 drops a merge whose last crossing is freed and counts it (freed_merges).' },
  { id: 'terminal-verdicts', tag: 'F0-T11g′', note: 'invalid_sumo_run stops without an automatic rerun (a rerun of a deterministic seed repeats itself). A failed A/A gate on either side grows K like the SUMO gate (spec §7.3, R2-M5). Still failing at K_max: the SUMO A/A gives undecidable (reason sumo_aa_gate); the Junction A/A gives stochastic_mismatch (reason junction_aa_gate; spec §7.3 「隨機性不一致」).' },
  { id: 'departure-tick', tag: '[選擇]', note: 'A trip departs at tick floor(t / 0.1) + 1 on both sides.' },
  { id: 'leader-headway', tag: 'repo value', note: 'leader_headway_s = SUMO tau = 1 s, the engine default max(1, dt) (research/corridor-world.mjs:260-261).' },
  { id: 'sumo-depart-pos', tag: '[選擇]', note: 'SUMO departPos is left at its default; Junction enters with its default front position (the vehicle length).' },
  { id: 'behaviour-legacy', tag: 'note', note: 'This branch\'s CorridorWorld has no behaviour_legacy option (G27 1b not merged); every SeedResult records null.' }
]);

function applicableSet(template) {
  // F0-T10f/g: from the template, never from event counts. Q1, Q2, Q6, Q7 always apply.
  const set = new Set(['Q1', 'Q2', 'Q6', 'Q7']);
  if ((template.map.lane_change_zones ?? []).length > 0) { set.add('Q3'); set.add('Q4'); }
  if (template.lowering.entrances.length > 0) set.add('Q5');
  return new Set(QUANTITIES.filter((q) => set.has(q)));
}

const NOT_INSERTED_NOTE = 'Vehicles never inserted are not judged (spec §7.3 is silent); an insertion backlog can hide demand differences (F0-T11d).';

// m-6: a quantity declared not applicable from the template (no zones, no entrance) throws in the stats when a side still has events
// (F0-T10g). Name the likely cause instead of passing the bare stats error on.
function judged(stage, run) {
  try {
    return run();
  } catch (e) {
    if (/declared not applicable but has events/.test(e.message)) {
      fail(`${stage}: ${e.message}. The template has no zone (or no entrance) for this quantity, so these are changes outside every zone, `
        + 'for example SUMO changes in a netconvert-freed piece (F0-T8f); not judged');
    }
    throw e;
  }
}

// m-3: the SUMO settings, read back from sumoArgs so they cannot drift from what is passed.
function sumoArgSettings(overtakeRight) {
  const a = sumoArgs({ net: 'net', routes: 'routes', seed: 1, end_s: 1, fcd: 'fcd', collisions: 'collisions', statistics: 'statistics', sumo_overtake_right: overtakeRight });
  const v = (k) => a[a.indexOf(k) + 1];
  return { step_length_s: Number(v('--step-length')), lanechange_duration_s: Number(v('--lanechange.duration')), time_to_teleport: Number(v('--time-to-teleport')),
    collision_action: v('--collision.action'), precision: Number(v('--precision')), args_overtake_right: v('--lanechange.overtake-right') };
}

const invalidOf = (results) => results.filter((r) => (r.failures?.collisions ?? 0) + (r.failures?.teleports ?? 0) > 0)
  .map((r) => ({ seed: r.seed, collisions: r.failures.collisions, teleports: r.failures.teleports }));

function gateSummary(g) {
  return { passed: g.passed, joint_pass_rate: g.joint_pass_rate, per_quantity_rate: g.per_quantity_rate, N_q: g.N_q, not_applicable: g.not_applicable };
}

// ---------------------------------------------------------------------------------------------------------------
// The equivalence run.

/** The real seed runners of runEquivalence: both sides flag crossings in the same freed pieces (F0-T11e). */
export function defaultSeedRunners(built, spec, { sumo, dir, sumo_overtake_right, net, freed_pieces, seed_runners = {}, q4_position_basis = 'lane_s' }) {
  const { sumo: sumoSeed = runSumoSeed, junction: junctionSeed = runJunctionSeed } = seed_runners; // seed_runners: a test seam only (N6)
  const q4 = q4_position_basis === 'lane_s' ? {} : { q4_position_basis }; // F1-R14: the default passes nothing new
  return {
    sumo: (seed) => sumoSeed(built, spec, seed, { sumo, dir, sumo_overtake_right, net: { ...net, freed_pieces }, ...q4 }),
    junction: (seed) => junctionSeed(built, spec, seed, { freed_pieces, ...q4 })
  };
}

/**
 * F1-R14: the seed results as the statistics read them. With "lane_s" (the default) they are the results themselves. With
 * "reference_station" each crossing's `s_m` (the Q4 position) is its `reference_s_m`; the stored results keep both.
 */
export function q4PositionView(q4_position_basis = 'lane_s') {
  if (!Q4_POSITION_BASES.includes(q4_position_basis)) bad(`q4_position_basis must be "lane_s" or "reference_station", not ${q4_position_basis}`);
  if (q4_position_basis === 'lane_s') return (results) => results;
  return (results) => results.map((r) => ({ ...r, crossings: (r.crossings ?? []).map((c) => {
    if (!finite(c.reference_s_m)) fail(`seed ${r.seed} (${r.side}): a crossing has no reference_s_m under q4_position_basis reference_station`);
    return { ...c, s_m: c.reference_s_m };
  }) }));
}

/**
 * Runs the spec §7.3 comparison on a template (the buildFreewayTemplate parameters) and a demand spec. `sumo_overtake_right` and
 * `max_runs` are required. Writes `planned_runs.json` (before any run after the 4 initial SUMO seeds) and `report.json` into `dir`.
 * `runners` ({ sumo(seed), junction(seed), net() }) and `B` are test hooks; the defaults run the simulators and B = 1000.
 */
export async function runEquivalence({ template, spec, rules, sumo, netconvert, dir, sumo_overtake_right, max_runs, B = BOOTSTRAP_B, runners, q4_position_basis = 'lane_s' } = {}) {
  if (typeof sumo_overtake_right !== 'boolean') fail('sumo_overtake_right is required (G12F0-N1)');
  if (max_runs === undefined || max_runs === null) fail('max_runs is required (controller sets it per run)');
  if (!(Number.isInteger(max_runs) && max_runs >= 4)) fail(`max_runs must be an integer of at least 4, the R15 schedule seeds (got ${max_runs})`);
  if (typeof dir !== 'string' || dir === '') bad('dir is required');
  if (!(Number.isInteger(B) && B > 0)) bad('B must be a positive integer');
  const judge_view = q4PositionView(q4_position_basis);
  if (!isObj(template) || !isObj(template.mainline)) bad('template must be the buildFreewayTemplate parameters');
  const resolved = resolveFreewayRules(rules);
  const built = buildFreewayTemplate(template, resolved, { equivalence: true });
  validateEquivalence(built, spec);
  if (template.mainline.speed_limit_mps !== spec.speed_limit_mps) {
    bad(`spec.speed_limit_mps ${spec.speed_limit_mps} differs from the template mainline limit ${template.mainline.speed_limit_mps} (R10: one uniform limit)`);
  }
  await mkdir(dir, { recursive: true });
  const sumoDir = join(dir, 'sumo');
  const ncPath = netconvert ?? (typeof sumo === 'string' ? join(dirname(sumo), 'netconvert') : undefined);
  const netInfo = runners?.net ? await runners.net(built) : await buildEquivalenceNet(built, spec, { netconvert: ncPath, dir: join(sumoDir, 'net') });
  const freedList = netInfo?.freed_pieces ?? (netInfo?.plain ? freedPieces(built, netInfo.plain, deadEndLcPairs(netInfo.log ?? '')) : []);
  const defaults = defaultSeedRunners(built, spec, { sumo, dir: sumoDir, sumo_overtake_right, net: netInfo, freed_pieces: freedList, q4_position_basis });
  const runSumo = runners?.sumo ?? defaults.sumo;
  const runJunction = runners?.junction ?? defaults.junction;

  const applicable = applicableSet(built);
  const zone_ids = (built.map.lane_change_zones ?? []).map((z) => z.id);
  const report = {
    verdict: null,
    evidence_class: 'in_sample_diagnostic', // spec §8.1, until a G12-D15 holdout registration exists
    label: SPEED_FACTOR_LABEL,
    planned_runs: null,
    rules: resolved,
    sumo_settings: { overtake_right: sumo_overtake_right, ...sumoArgSettings(sumo_overtake_right), tau_s: LEADER_HEADWAY_S, sigma: 0, max_speed_mps: 2 * spec.speed_limit_mps },
    sumo_nondefaults: sumoNondefaults(sumo_overtake_right),
    netconvert_nondefaults: [...NETCONVERT_NONDEFAULTS],
    sumo_defaults_kept: SUMO_DEFAULTS_KEPT.map((d) => ({ ...d })),
    junction_settings: { following: FOLLOWING, leader_headway_s: LEADER_HEADWAY_S, step_s: STEP_S, behaviour_legacy: null },
    structural_gaps: structuralGaps(built, spec, freedList),
    realism_gaps: REALISM_GAPS.map((g) => ({ ...g })),
    interpretations: INTERPRETATIONS.map((g) => ({ ...g })),
    harness_choices: HARNESS_CHOICES.map((g) => ({ ...g })),
    applicable: [...applicable],
    bootstrap: { B, generator: 'mulberry32 (createRng)', seed: BOOTSTRAP_RNG_SEED },
    seeds: null,
    K: null,
    quantities: { schedule: null, attempts: [] },
    invalid_sumo_seeds: [],
    reason: null,
    non_finite_encoding: NON_FINITE_NOTE,
    ...(q4_position_basis !== 'lane_s' && { q4_position_basis }) // F1-R14: written only when not the default
  };
  return runEquivalenceFlow({ dir, max_runs, B, runSumo, runJunction, applicable, zone_ids, report, judge_view });
}

/**
 * The spec §7.3 run flow of runEquivalence, shared with the G12 F1 interchange runner (Task 6): the 4 initial SUMO seeds, the R15
 * schedule and `planned_runs.json`, the A/A gates and the verdict, with the seed cache, `seeds/*.json` and `report.json`. `report` is the
 * report body without the run fields; `judge_view` maps seed results to what the statistics read (q4PositionView).
 */
export async function runEquivalenceFlow({ dir, max_runs, B, runSumo, runJunction, applicable, zone_ids, report, judge_view = (results) => results } = {}) {
  await mkdir(join(dir, 'seeds'), { recursive: true });
  const cache = new Map();
  const counts = { sumo: 0, junction: 0 };
  const seedRun = async (side, block, i) => {
    const seed = seedFor(block, i);
    const key = `${side}:${seed}`;
    if (!cache.has(key)) {
      if (counts.sumo + counts.junction >= max_runs) fail(`internal: run ${counts.sumo + counts.junction + 1} would exceed max_runs ${max_runs}`);
      counts[side] += 1;
      const r = await (side === 'sumo' ? runSumo(seed) : runJunction(seed));
      if (r?.seed !== seed || r?.side !== side) fail(`seed runner returned ${r?.side} seed ${r?.seed} for ${side} seed ${seed}`);
      cache.set(key, r);
      await writeFile(join(dir, 'seeds', `${side}-${seed}.json`), encodeJson(r)); // m-1: a report can be rechecked without rerunning
    }
    return cache.get(key);
  };
  const block = async (side, b, K) => {
    const out = [];
    for (let i = 0; i < K; i += 1) out.push(await seedRun(side, b, i));
    return out;
  };

  const sideTotals = () => {
    const all = [...cache.values()];
    const sum = (side, f) => all.filter((r) => r.side === side).reduce((n, r) => n + (f(r) ?? 0), 0);
    const most = (side, f) => all.filter((r) => r.side === side).reduce((n, r) => Math.max(n, f(r) ?? 0), 0);
    return {
      null_zone_crossings: { sumo: sum('sumo', (r) => r.null_zone_crossings), junction: sum('junction', (r) => r.null_zone_crossings) },
      unfinished_required: { sumo: sum('sumo', (r) => r.forced_change_failures?.unfinished_required), junction: sum('junction', (r) => r.forced_change_failures?.unfinished_required) },
      stalled_at_lane_end: { sumo: sum('sumo', (r) => r.forced_change_failures?.stalled_at_lane_end), junction: sum('junction', (r) => r.forced_change_failures?.stalled_at_lane_end),
        note: [...cache.values()].find((r) => r.forced_change_failures?.note)?.forced_change_failures.note ?? null },
      in_flight_at_end: { sumo: sum('sumo', (r) => r.in_flight_at_end), junction: sum('junction', (r) => r.in_flight_at_end) },
      not_inserted: { sumo: sum('sumo', (r) => r.not_inserted), junction: sum('junction', (r) => r.not_inserted), note: NOT_INSERTED_NOTE },
      freed_crossings: { sumo: sum('sumo', (r) => r.freed_crossings), junction: sum('junction', (r) => r.freed_crossings) },
      freed_merges: { sumo: sum('sumo', (r) => r.freed_merges), junction: sum('junction', (r) => r.freed_merges) },
      unserved_zone_changes: { sumo: sum('sumo', (r) => r.keep_right?.unserved_zone_changes), junction: sum('junction', (r) => r.keep_right?.unserved_zone_changes) },
      insertion_delayed: { sumo: sum('sumo', (r) => r.insertion?.delayed), junction: sum('junction', (r) => r.insertion?.delayed) },
      insertion_slowed: { sumo: sum('sumo', (r) => r.insertion?.slowed), junction: sum('junction', (r) => r.insertion?.slowed) },
      insertion_zero_speed: { sumo: sum('sumo', (r) => r.insertion?.zero_speed), junction: sum('junction', (r) => r.insertion?.zero_speed) },
      insertion_max_delay_s: { sumo: most('sumo', (r) => r.insertion?.max_delay_s), junction: most('junction', (r) => r.insertion?.max_delay_s) }
    };
  };
  const finish = async (verdict, K = null, extra = {}) => {
    const runOf = (side, b) => [...cache.values()].filter((r) => r.side === side && (r.seed - 1) % 162 === b).map((r) => r.seed).sort((p, q) => p - q);
    Object.assign(report, extra, {
      verdict, K,
      seeds: { formula: 'seedFor(block, i) = 1 + 162 i + block (R9)', sumo_verdict_block: SUMO_VERDICT_BLOCK, junction_verdict_block: JUNCTION_VERDICT_BLOCK,
        sumo_aa_blocks: '2 + 2p + a (p in 0..39, a in {0, 1})', junction_aa_blocks: '82 + 2p + a', sumo_verdict: runOf('sumo', SUMO_VERDICT_BLOCK),
        junction_verdict: runOf('junction', JUNCTION_VERDICT_BLOCK), runs: { ...counts, total: counts.sumo + counts.junction }, max_runs },
      totals: sideTotals()
    });
    const t = report.totals;
    report.warnings = [];
    if (t.not_inserted.sumo + t.not_inserted.junction > 0) {
      report.warnings.push(`not_inserted: ${t.not_inserted.sumo} SUMO and ${t.not_inserted.junction} Junction vehicles were never inserted (F0-T11d). ${NOT_INSERTED_NOTE}`);
    }
    const admission = (side) => ({ slowed: t.insertion_slowed[side], zero_speed: t.insertion_zero_speed[side], delayed: t.insertion_delayed[side],
      max_delay_s: t.insertion_max_delay_s[side] });
    const [aj, as] = [admission('junction'), admission('sumo')];
    if (aj.slowed + aj.zero_speed + aj.delayed + as.slowed + as.zero_speed + as.delayed > 0) {
      report.warnings.push(`${ADMISSION_GAP}: Junction admitted ${aj.slowed} vehicles below the requested speed (${aj.zero_speed} at 0 m/s) and delayed `
        + `${aj.delayed} (max ${aj.max_delay_s} s); SUMO delayed ${as.delayed} insertions (max ${as.max_delay_s} s) and slowed ${as.slowed}. `
        + 'The sides admit differently at the entrances: upstream Q1/Q2 may be confounded (F0-T11h).');
    }
    for (const g of report.structural_gaps) {
      if (g.id === ADMISSION_GAP) Object.assign(g, { junction: aj, sumo: as });
      if (g.id === 'F-05:keep-right-not-built') g.unserved_zone_changes = { ...t.unserved_zone_changes };
      if (g.id === 'netconvert:dead-end-lc-prohibition') Object.assign(g, { freed_crossings: { ...t.freed_crossings }, freed_merges: { ...t.freed_merges } });
    }
    const text = encodeJson(report);
    await writeFile(join(dir, 'report.json'), text);
    return JSON.parse(text);
  };

  // R15: the 4 initial SUMO seeds (block 0, i = 0..3), checked (R-M4) before the schedule uses them.
  const initial = await block('sumo', SUMO_VERDICT_BLOCK, 4);
  let invalid = invalidOf(initial);
  if (invalid.length > 0) return finish('invalid_sumo_run', null, { invalid_sumo_seeds: invalid });
  const schedule = seedSchedule(judge_view(initial), { congested: congestedIntervals(initial), zone_ids });
  report.quantities.schedule = { N_min: schedule.N_min, per_quantity: schedule.per_quantity, zero_items: schedule.zero_items, K_start: schedule.K_start,
    K_max: schedule.K_max, detail: schedule.detail };
  const at = (K) => ({ sumo: RUNS_PER_K * K, junction: RUNS_PER_K * K });
  const planned = { K_start: schedule.K_start, K_max: schedule.K_max, per_side: { at_K_start: at(schedule.K_start), at_K_max: at(schedule.K_max) },
    cumulative_total_at_K_max: 2 * RUNS_PER_K * schedule.K_max, max_runs,
    note: 'Per side 81 K: K verdict seeds + 2 arms x 40 pairs x K A/A seeds. A larger K extends each block and reuses the seeds already run (R9); the 4 initial seeds are block 0, i = 0..3. max_runs counts simulations only.' };
  await writeFile(join(dir, 'planned_runs.json'), encodeJson(planned));
  report.planned_runs = planned;
  if (planned.cumulative_total_at_K_max > max_runs) return finish('undecidable_budget');

  let K = schedule.K_start;
  for (;;) {
    const S0 = await block('sumo', SUMO_VERDICT_BLOCK, K);
    invalid = invalidOf(S0);
    if (invalid.length > 0) return finish('invalid_sumo_run', K, { invalid_sumo_seeds: invalid });
    const congested = congestedIntervals(S0); // R16, per K, fixed before any bootstrap
    const sumoArms = [];
    for (let p = 0; p < AA_PAIRS; p += 1) sumoArms.push([await block('sumo', sumoAaBlock(p, 0), K), await block('sumo', sumoAaBlock(p, 1), K)]);
    invalid = invalidOf(sumoArms.flat(2)); // R-M4: before aaGate
    if (invalid.length > 0) return finish('invalid_sumo_run', K, { invalid_sumo_seeds: invalid });
    const attempt = { K, congested: [...congested].sort((a, b) => a - b), sumo_aa: null, junction_aa: null, verdict: null };
    report.quantities.attempts.push(attempt);
    const gateS = judged('SUMO A/A', () => aaGate((p) => sumoArms[p].map(judge_view), { P: AA_PAIRS, required: AA_REQUIRED, rng: createRng(BOOTSTRAP_RNG_SEED), congested, B, applicable }));
    attempt.sumo_aa = gateSummary(gateS);
    if (!gateS.passed) {
      if (K >= schedule.K_max) return finish('undecidable', K, { reason: 'sumo_aa_gate' });
      K = schedule.next(K);
      continue;
    }
    const junctionArms = [];
    for (let p = 0; p < AA_PAIRS; p += 1) junctionArms.push([await block('junction', junctionAaBlock(p, 0), K), await block('junction', junctionAaBlock(p, 1), K)]);
    const gateJ = judged('Junction A/A', () => aaGate((p) => junctionArms[p].map(judge_view), { P: AA_PAIRS, required: AA_REQUIRED, rng: createRng(BOOTSTRAP_RNG_SEED), congested, B, applicable }));
    attempt.junction_aa = gateSummary(gateJ);
    if (!gateJ.passed) {
      // F0-T11g′: the Junction A/A grows K like the SUMO one (spec §7.3, R2-M5); still failing at K_max it is 「隨機性不一致」 (spec §7.3).
      if (K >= schedule.K_max) return finish('stochastic_mismatch', K, { reason: 'junction_aa_gate' });
      K = schedule.next(K);
      continue;
    }
    const J = await block('junction', JUNCTION_VERDICT_BLOCK, K);
    const verdict = judged('verdict', () => judgeScenario(judge_view(J), judge_view(S0), { rng: createRng(BOOTSTRAP_RNG_SEED), congested, B, applicable }));
    attempt.verdict = verdict;
    return finish(verdict.pass ? 'pass' : 'fail', K);
  }
}

// ---------------------------------------------------------------------------------------------------------------
// CLI (never run in SUITE).

/** Reads a template file: { _comment?, rules?, params }. */
export function readTemplateFile(text) {
  const json = JSON.parse(text);
  if (!isObj(json) || !isObj(json.params)) bad('a template file holds { "_comment"?, "rules"?, "params": <buildFreewayTemplate parameters> }');
  return { params: json.params, rules: json.rules };
}
function readDemandFile(text) {
  const { _comment, ...spec } = JSON.parse(text);
  return spec;
}

function findTool(name) {
  const dirs = [...(process.env.SUMO_HOME ? [join(process.env.SUMO_HOME, 'bin')] : []), join(process.cwd(), '.junction-env', 'sumo', 'bin'),
    ...(process.env.PATH ?? '').split(delimiter)];
  return dirs.map((d) => join(d, name)).find((f) => existsSync(f)) ?? null;
}

/**
 * Where --junction-only takes its freed pieces (r-m4): 'none' with --no-freed-pieces, else 'netconvert'. Without netconvert and without the
 * flag it throws, so a SeedResult never depends silently on whether netconvert is installed. Any template, since only netconvert's log
 * says which prohibitions it frees; so the template is not a parameter (Task 11 carry-review M-3). A template with no ramps therefore
 * also needs netconvert or the flag.
 */
export function junctionOnlyFreedPieces({ netconvert, no_freed_pieces }) {
  if (no_freed_pieces) return 'none';
  if (!netconvert) fail('netconvert not found: the freed pieces (F0-T11e) need it; pass --no-freed-pieces to run without them');
  return 'netconvert';
}

export async function main(argv) {
  const args = new Map();
  const flags = new Set();
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--junction-only' || a === '--no-freed-pieces') { flags.add(a); continue; }
    if (!a.startsWith('--') || i + 1 >= argv.length) fail(`unexpected argument ${a}`);
    args.set(a, argv[i + 1]);
    i += 1;
  }
  const need = (k) => { if (!args.has(k)) fail(`${k} is required`); return args.get(k); };
  const { params, rules: fileRules } = readTemplateFile(readFileSync(need('--template'), 'utf8'));
  const spec = readDemandFile(readFileSync(need('--demand'), 'utf8'));
  const out = need('--out');
  if (args.has('--rules') && fileRules !== undefined) fail('the template file already holds rules; give them once');
  const rules = args.has('--rules') ? JSON.parse(readFileSync(args.get('--rules'), 'utf8')) : fileRules;
  // Task 11 carry-review M-2: the flag has no meaning in a full run, so it is refused there rather than ignored.
  if (flags.has('--no-freed-pieces') && !flags.has('--junction-only')) fail('--no-freed-pieces applies only with --junction-only');
  if (flags.has('--junction-only')) {
    const seed = Number(need('--seed'));
    if (!Number.isInteger(seed)) fail('--seed must be an integer');
    const built = buildFreewayTemplate(params, resolveFreewayRules(rules), { equivalence: true });
    // The freed pieces (F0-T11e) come from netconvert; the SeedResult records the pieces it used (r-m4: never silently none).
    const source = junctionOnlyFreedPieces({ netconvert: findTool('netconvert'), no_freed_pieces: flags.has('--no-freed-pieces') });
    await mkdir(out, { recursive: true });
    const freed = source === 'netconvert' ? (await buildEquivalenceNet(built, spec, { netconvert: findTool('netconvert'), dir: join(out, 'net') })).freed_pieces : [];
    const text = encodeJson(runJunctionSeed(built, spec, seed, { freed_pieces: freed }));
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
  const netconvert = findTool('netconvert');
  if (!sumo || !netconvert) fail('sumo and netconvert are required ($SUMO_HOME/bin, .junction-env/sumo/bin or PATH)');
  await mkdir(out, { recursive: true });
  const report = await runEquivalence({ template: params, spec, rules, sumo, netconvert, dir: out, sumo_overtake_right: ot === 'true', max_runs: maxRuns });
  process.stdout.write(`${report.verdict}\n`);
}

// G12 F1 Task 6: the pieces the interchange runner (the G12 F1 equivalence module) reuses unchanged. New exports only; no F0 path
// reads them through these names.
export const EQUIVALENCE_SETTINGS = Object.freeze({ STEP_S, STEP_NS, PERIOD_S, FOLLOWING, LEADER_HEADWAY_S, FACTOR_MIN, BOOTSTRAP_B, BOOTSTRAP_RNG_SEED });
export {
  HARNESS_CHOICES, INTERPRETATIONS, REALISM_GAPS, SUMO_DEFAULTS_KEPT, findTool, readDemandFile, structuralGaps, sumoArgSettings, sumoNondefaults
};

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main(process.argv.slice(2)).catch((e) => { process.stderr.write(`${e.message}\n`); process.exitCode = 1; });
}
