// G12 F0, Task 14: the per-step cost probe of the SUMO background / Junction hotspot co-simulation (spec §3.4, strategy §5 item 3).
// New-file CLI, never in SUITE. It runs one SUMO background freeway, exported from a Task 7 template by Task 8, with one Junction
// CorridorWorld per hotspot window, on the existing two-way co-sim path:
//   cosim/boundary-transport.mjs SumoBoundarySession + cosim/bridge.mjs OneWayBridge with planReturn + cosim/return-traffic.mjs
//   SumoReturnQueue/planSumoReturn, as runA05OneWay({ bidirectional: true }) (cosim/a05-oneway.mjs:121-127), on a synthetic net as in
//   cosim/synthetic-live.test.mjs:131-203 (plain XML -> netconvert -> parseNet -> indexCoreMap/matchLanes -> SumoReturnQueue).
// The one-way default (SUMO keeps every vehicle) is never used. The cosim/ files are imported read-only.
//
//   node research/freeway-cosim-cost-probe.mjs [--lanes 3] [--length-km 10] [--hotspots 1,2,4] [--veh-per-h 1200,...] [--steps n]
//        --out <dir> [--plumbing] [--seed 1] [--sumo PATH] [--netconvert PATH]
//
// Per step it times three things separately: session.advanceSumo (the TraCI step and subscriptions), session.stepJunction (the
// Junction step and the custody exchange: removals from SUMO on entry, insertions back into SUMO on exit) and the ledger check.
// `--plumbing` runs the same steps without timing (`timings: null`) and skips the load guard.
//
// Harness choices, flagged [選擇] (no spec or repo value names a probe road; none of them is a model value):
//   - Road. A straight `--lanes`-lane freeway of `--length-km`, defaults 3 lanes and 10 km: spec §10's "雙向 6 車道 10 km" case, one
//     direction. Vd 100 km/h rural (a table 3.4 row, DESIGN_CODE) with a 100 km/h limit (Vd), no ramps, car only (R7, R29).
//   - No lane-change zones (no dashed markings). Then the SUMO export restricts every lane change to class emergency (F0-T8d) and
//     Junction has no zone, so neither side changes lanes, and the SUMO net is one edge. The probe times the boundary exchange; lane
//     changing is out of its scope.
//   - Windows. `HOTSPOT_WINDOW_M` = 500 m each (spec §10: hotspot windows are "各一段數百公尺"), centred at (i + 1/2) L / h.
//   - Demand. `--veh-per-h` is per lane: one Poisson flow per lane from the start to the end (demandRealisation, R8-R10), so a run
//     at q puts lanes x q veh/h on the road. The seed default is 1.
//   - SUMO vType tau and Junction leader headway: 1 s, as the equivalence runner (research/freeway-equivalence.mjs:62); vType
//     maxSpeed 2 x the limit (R10). Junction's closed_loop carries only the boundary keys (cosim/synthetic-live.test.mjs:157).
//   - Cost bins. The p50/p95/p99 table against the SUMO vehicle count bins steps by BIN_VEHICLES = 50 vehicles (reporting only).
//   - More than one hotspot is unsupported: see hotspotSupport. A requested unsupported count makes the probe exit 2 after the report
//     is written (ruling F0-T14c).
//
// Pass rule. A run passes only if it completes its steps with no error, hands at least one vehicle each way, and SUMO's
// collision-output holds zero collisions; a missing or unparsable collisions.xml fails the run (spec §7.1, ruling F0-T14e). Every
// teleport throws at its step (assertTeleportFree). A second hand-in of the same SUMO vehicle throws (assertNoReentry, F0-T14d).
//
// Known properties, for the Step 7 write-up (cost-probe.md):
//   - The SUMO step length is read back from TraCI delta T (0x7b) and checked by assertStepAlignment before the first step.
//   - boundaryTransfer is not wired into the live exchange. The existing custody design (cosim/boundary-transport.mjs #commit) removes
//     a vehicle from SUMO when Junction requests it, so demand above the Junction entry's supply waits in Junction's admission queue
//     (`junction_pending`), not upstream in SUMO as spec §3.4's "交接" describes.
//   - Confirming a returned vehicle's SUMO insertion (cosim/boundary-transport.mjs:93-96) runs inside advanceSumo, so its cost lands in
//     the advance span, not the Junction span. `sumo_vehicles` is sampled after the exchange. No warm-up steps are excluded.
//   - In a timed sweep the load is re-checked before every run; a run that would start above the limit stops the sweep (exit 3)
//     after the report is written. Each run records its own `uptime`.
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { loadavg } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { parseArgs } from 'node:util';
import { SumoBoundarySession } from '../cosim/boundary-transport.mjs';
import { OneWayBridge } from '../cosim/bridge.mjs';
import { indexCoreMap, matchLanes, summarizeMatch } from '../cosim/lane-map.mjs';
import { planSumoReturn, SumoReturnQueue } from '../cosim/return-traffic.mjs';
import { parseNet } from '../cosim/sumo-net.mjs';
import { CMD, TraciClient, VAR } from '../cosim/traci.mjs';
import { CorridorWorld } from './corridor-world.mjs';
import { buildFreewayTemplate } from './freeway-template.mjs';
import { NETCONVERT_NONDEFAULTS, buildSumoNet, exportSumoPlain, sumoTrips, sumoVehicleTypes } from './freeway-sumo-export.mjs';
import { demandRealisation, sumoTripRows } from './freeway-equivalence.mjs';
import {
  DELTA_T, JUNCTION_STEP_NS, MIN_EXPECTED, STARTING_TELEPORT_NUMBER, SUMO_STEP_S, assertNoReentry, assertStepAlignment, assertTeleportFree,
  cosimLedgerTerms, createCosimLedger, cutFreewayWindow, hotspotScenario, ledgerSeries, restrictHandIn
} from './freeway-cosim-boundary.mjs';

const LOAD_LIMIT = 4; // plan Global Constraints "Load": wait while the 1-minute load average is above 4
const DESIGN_SPEED_KPH = 100; // [選擇] a table 3.4 row
const SPEED_LIMIT_MPS = 100 / 3.6; // [選擇] the limit equals Vd
const DEFAULT_LANES = 3; // [選擇] spec §10 "雙向 6 車道", one direction
const DEFAULT_LENGTH_KM = 10; // [選擇] spec §10 "10 km"
const HOTSPOT_WINDOW_M = 500; // [選擇] spec §10 "各一段數百公尺"
const LEADER_HEADWAY_S = 1; // research/freeway-equivalence.mjs:62 (SUMO vType tau set equal)
const BIN_VEHICLES = 50; // [選擇] reporting bins only
const DEFAULT_SEED = 1; // [選擇]
const BEHAVIOUR_LEGACY_NOTE = "This branch's CorridorWorld has no behaviour_legacy option (G27 1b not merged); recorded as null (research/freeway-equivalence.mjs:27-29).";

const fail = (message) => { throw new Error(message); };
const sha256 = (path) => createHash('sha256').update(readFileSync(path)).digest('hex');
const ms = (a, b) => Number(b - a) / 1e6;

/** Nearest-rank percentiles (the ceil(q n)-th smallest sample) of per-step times. */
export function summarizeStepTimes(samples) {
  if (!Array.isArray(samples)) fail('summarizeStepTimes: samples must be an array');
  if (!samples.every((x) => typeof x === 'number' && Number.isFinite(x))) fail('summarizeStepTimes: every sample must be a finite number');
  const n = samples.length;
  if (n === 0) return { p50: null, p95: null, p99: null, n: 0 };
  const sorted = [...samples].sort((a, b) => a - b);
  const at = (q) => sorted[Math.max(1, Math.ceil(q * n)) - 1];
  return { p50: at(0.5), p95: at(0.95), p99: at(0.99), n };
}

/**
 * Task 14 stop condition. More than one hotspot needs one bridge, custody queue and session per window on one TraCI connection.
 * SumoBoundarySession.advanceSumo steps SUMO itself and feeds every departed and arrived id and every vehicle result into its own bridge,
 * so the existing classes cannot share a connection without a new layer or a cosim/ edit; neither is built.
 */
export function hotspotSupport(n) {
  if (!Number.isSafeInteger(n) || n < 1) fail(`--hotspots values must be positive integers, got ${n}`);
  if (n === 1) return { hotspots: 1, supported: true };
  return {
    hotspots: n, supported: false,
    reason: 'SumoBoundarySession.#advance calls traci.step itself (cosim/boundary-transport.mjs:85) and feeds every DEPARTED_IDS/ARRIVED_IDS '
      + 'entry and every vehicle subscription result into its own bridge (cosim/boundary-transport.mjs:92-103). Two sessions on one TraCI '
      + 'connection would advance SUMO twice per tick (the clock check at :86-88 then fails) and count every vehicle in both bridges. '
      + 'Sharing one connection needs a layer cosim/ does not have; Task 14 does not edit cosim/ or build one, so --hotspots > 1 is unsupported.'
  };
}

/** Collisions in a SUMO collision-output file: { count, first (up to 5) }, or null when the file is missing or unparsable (F0-T14e). */
export function countCollisions(text) {
  if (typeof text !== 'string') return null;
  const body = text.replace(/<!--[\s\S]*?-->/g, '');
  const open = body.match(/<collisions\b[^>]*?(\/>|>)/);
  if (!open) return null;
  if (open[1] === '/>') return { count: 0, first: [] };
  if (!/<\/collisions>\s*$/.test(body)) return null;
  const inner = body.slice(open.index + open[0].length, body.lastIndexOf('</collisions>'));
  const elements = inner.match(/<collision\s[^>]*\/>/g) ?? [];
  if (inner.replace(/<collision\s[^>]*\/>/g, '').trim() !== '') return null;
  const attr = (el, k) => el.match(new RegExp(`\\s${k}="([^"]*)"`))?.[1];
  return { count: elements.length, first: elements.slice(0, 5).map((el) => Object.fromEntries(['time', 'type', 'lane', 'collider', 'victim']
    .map((k) => [k, attr(el, k)]).filter(([, v]) => v !== undefined))) };
}

/** A run passes when it finished its steps without error, handed over each way, and SUMO reported zero collisions (spec §7.1). */
export function runPassed({ error, steps_recorded, steps, handovers, collisions }) {
  return error === null && steps_recorded === steps && handovers.sumo_to_junction >= 1 && handovers.junction_to_sumo >= 1
    && collisions !== null && collisions?.count === 0;
}

/** F0-T14c: 0 only when every requested hotspot count is supported and every run passed; otherwise 2. */
export function probeExitCode(report) {
  const ok = report.hotspots.every((h) => h.supported) && report.runs.length > 0 && report.runs.every((r) => r.passed);
  return ok ? 0 : 2;
}

/** Hotspot windows: `h` windows of HOTSPOT_WINDOW_M centred at (i + 1/2) L / h. */
export function placeWindows(L, h, window_m = HOTSPOT_WINDOW_M) {
  return Array.from({ length: h }, (_, i) => {
    const c = ((i + 0.5) * L) / h;
    return { from_m: c - window_m / 2, to_m: c + window_m / 2 };
  });
}

function binary(name, explicit) {
  if (explicit) return explicit;
  const home = process.env.SUMO_HOME;
  if (!home || !existsSync(join(home, 'bin', name))) fail(`${name} not found: source .junction-env/activate.sh (SUMO_HOME) or pass --${name}`);
  return join(home, 'bin', name);
}

/** The timing block of one run: per-part percentiles, and the same against the SUMO vehicle count in BIN_VEHICLES bins. */
export function summarizeTimings(samples) {
  return {
    unit: 'ms', advance_sumo: summarizeStepTimes(samples.map((r) => r.advance_ms)), step_junction: summarizeStepTimes(samples.map((r) => r.junction_ms)),
    ledger: summarizeStepTimes(samples.map((r) => r.ledger_ms)), total: summarizeStepTimes(samples.map((r) => r.total_ms)),
    by_sumo_vehicles: sumoVehicleBins(samples)
  };
}

function sumoVehicleBins(rows) {
  const bins = new Map();
  for (const r of rows) {
    const lo = Math.floor(r.sumo_vehicles / BIN_VEHICLES) * BIN_VEHICLES;
    if (!bins.has(lo)) bins.set(lo, []);
    bins.get(lo).push(r);
  }
  return [...bins.entries()].sort(([a], [b]) => a - b).map(([lo, list]) => ({
    sumo_vehicles: [lo, lo + BIN_VEHICLES], n: list.length,
    total_ms: summarizeStepTimes(list.map((r) => r.total_ms)), advance_sumo_ms: summarizeStepTimes(list.map((r) => r.advance_ms)),
    step_junction_ms: summarizeStepTimes(list.map((r) => r.junction_ms)), ledger_ms: summarizeStepTimes(list.map((r) => r.ledger_ms))
  }));
}

async function runHotspot({ lanes, template, plain, network, netPath, windows, vehPerHour, steps, seed, plumbing, sumo, dir }) {
  await mkdir(dir, { recursive: true });
  const [win] = windows; // one hotspot (hotspotSupport)
  const window = cutFreewayWindow(template, win);
  const scenario = hotspotScenario(window, { duration_ticks: steps, seed });
  const world = new CorridorWorld();
  let observation = world.reset(scenario);
  const core = indexCoreMap(scenario.map);
  const table = matchLanes(core, network);
  const match = summarizeMatch(core, table);
  if (match.unmatched.length || match.partly_matched.length || match.entries_uncovered.length || match.exits_uncovered.length) {
    fail(`matchLanes did not match every hotspot lane: ${JSON.stringify({ unmatched: match.unmatched, partly_matched: match.partly_matched,
      entries_uncovered: match.entries_uncovered, exits_uncovered: match.exits_uncovered })}`);
  }
  // Carry A-2: hand in only on the entry lanes at the upstream bound (never on a zone-entered deceleration lane).
  restrictHandIn(table, window);
  const entrySet = new Set(window.window.entry_lane_ids);

  const spec = { duration_s: steps * SUMO_STEP_S, speed_limit_mps: SPEED_LIMIT_MPS,
    flows: Array.from({ length: lanes }, (_, k) => ({
      entry_lane_id: `through-${k}`, exit_lane_id: `through-${k}`, veh_per_h: vehPerHour, composition: { car: 1 } })) };
  const trips = demandRealisation(spec, 'sumo', seed);
  const { rows } = sumoTripRows(template, spec, trips, plain);
  await writeFile(join(dir, 'types.rou.xml'), sumoVehicleTypes(['car'], { tau_s: LEADER_HEADWAY_S, max_speed_mps: 2 * SPEED_LIMIT_MPS }));
  await writeFile(join(dir, 'trips.rou.xml'), sumoTrips(rows));
  const sumoArgs = ['-n', netPath, '-r', 'types.rou.xml,trips.rou.xml', '--step-length', String(SUMO_STEP_S), '--begin', '0', '--seed', String(seed),
    '--no-step-log', '--time-to-teleport', '-1', '--collision.action', 'warn', '--collision-output', 'collisions.xml'];

  const custody = new SumoReturnQueue(SUMO_STEP_S);
  const bridge = new OneWayBridge({ core, table, network, step_s: SUMO_STEP_S, half: null,
    planBoundaryArrival: (row) => world.planBoundaryArrival(row),
    planReturn: (vehicle, target) => planSumoReturn(network, vehicle.edges, target.edgeIndex, core.lanes.get(target.exit), vehicle.length,
      vehicle.vClass, vehicle.width) });
  const ledger = createCosimLedger();
  const samples = [];
  let peak = { sumo_vehicles: 0, junction_active: 0, junction_pending: 0 };
  let lastSim = null;
  let error = null;
  let version = null;
  let deltaT = null;
  const uptimeAtStart = execFileSync('uptime', { encoding: 'utf8' }).trim();
  const byClass = () => {
    const out = {};
    for (const record of custody.checkpointState().core.values()) out[record.type] = (out[record.type] ?? 0) + 1;
    return out;
  };
  const traci = await TraciClient.launch(sumo, sumoArgs, { cwd: dir });
  try {
    version = await traci.version();
    deltaT = await traci.get(CMD.GET_SIM, DELTA_T);
    assertStepAlignment({ sumo_step_s: deltaT, junction_step_ns: scenario.manifest.step_ns });
    await traci.subscribeSimulation([VAR.DEPARTED_IDS, VAR.ARRIVED_IDS, MIN_EXPECTED, VAR.TIME, STARTING_TELEPORT_NUMBER]);
    const session = new SumoBoundarySession({ traci, bridge, world, custody });
    for (let tick = 1; tick <= steps; tick += 1) {
      const t0 = process.hrtime.bigint();
      const simulation = await session.advanceSumo(tick);
      const t1 = process.hrtime.bigint();
      assertTeleportFree(simulation[STARTING_TELEPORT_NUMBER], tick);
      const t2 = process.hrtime.bigint();
      const { frame, check } = await session.stepJunction(observation);
      const tJ = process.hrtime.bigint();
      // by_class deep-clones the custody state (checkpointState), so it is taken outside every timed span.
      const classes = plumbing || tick === steps ? byClass() : undefined;
      const t3 = process.hrtime.bigint();
      const terms = cosimLedgerTerms({ bridge, custody, check, simulation });
      if (classes !== undefined) terms.by_class = classes;
      ledger.record(tick, terms);
      const t4 = process.hrtime.bigint();
      assertNoReentry(frame.boundary.requested, tick);
      observation = frame.observation;
      lastSim = simulation;
      peak = { sumo_vehicles: Math.max(peak.sumo_vehicles, bridge.vehicles.size), junction_active: Math.max(peak.junction_active, check.active),
        junction_pending: Math.max(peak.junction_pending, check.pending) };
      if (!plumbing) {
        samples.push({ advance_ms: ms(t0, t1), junction_ms: ms(t2, tJ), ledger_ms: ms(t3, t4), total_ms: ms(t0, t1) + ms(t2, tJ) + ms(t3, t4),
          sumo_vehicles: bridge.vehicles.size });
      }
    }
  } catch (cause) {
    error = { name: cause?.name, message: cause?.message ?? String(cause), ...(cause?.step !== undefined && { step: cause.step }),
      ...(cause?.terms !== undefined && { terms: { ...cause.terms } }) };
  } finally {
    await traci.close().catch(() => {});
    await writeFile(join(dir, 'sumo.log'), traci.stderr ?? '');
  }
  const collisions = countCollisions(existsSync(join(dir, 'collisions.xml')) ? await readFile(join(dir, 'collisions.xml'), 'utf8') : null);
  const handovers = { sumo_to_junction: bridge.totals.requested, junction_to_sumo: custody.completed.length,
    offered_to_sumo: bridge.totals.exited, awaiting_sumo_insertion: custody.waitingCount, held_by_junction: custody.coreCount };
  const last = ledger.records.at(-1) ?? null;
  const series = ledgerSeries(ledger.records, { trips_scheduled: rows.length });
  const run = {
    uptime_at_start: uptimeAtStart,
    windows: [{ ...window.window }], boundary_count: window.window.entry_lane_ids.length + window.window.exit_lane_ids.length,
    veh_per_h_per_lane: vehPerHour, trips_scheduled: rows.length, steps_requested: steps,
    lane_match: { core_lanes: match.core_lanes, fully_matched: match.fully_matched, entries: match.entries, exits: match.exits,
      mean_offset_m: match.mean_offset_m, worst_lane_mean_offset_m: match.worst_lane_mean_offset_m, hand_in_lanes: [...entrySet].sort() },
    sumo: { version: version?.name ?? null, traci_api: version?.api ?? null, args: sumoArgs, delta_t_s: deltaT, peak_vehicles: peak.sumo_vehicles,
      final_vehicles: bridge.vehicles.size, min_expected_last: lastSim?.[MIN_EXPECTED] ?? null, collisions },
    junction: { peak_active: peak.junction_active, peak_pending: peak.junction_pending },
    ledger: { steps_recorded: ledger.steps, violations: ledger.violations().map(({ step, problem, terms }) => ({ step, problem, terms })), last,
      identity_failures_recounted: series.identity_failures, min_expected_residual: series.min_expected_residual,
      per_step: { columns: series.columns, rows: series.rows } },
    handovers, bridge_totals: { ...bridge.totals },
    skip_reasons: Object.fromEntries(Object.entries(Object.groupBy(bridge.skips, (s) => s.reason)).map(([k, list]) => [k, list.length])),
    error,
    timings: plumbing ? null : summarizeTimings(samples),
    passed: null
  };
  run.passed = runPassed({ error, steps_recorded: ledger.steps, steps, handovers, collisions });
  return run;
}

function parseList(text, name) {
  const list = String(text).split(',').map((s) => s.trim()).filter((s) => s !== '').map(Number);
  if (list.length === 0 || !list.every((x) => Number.isFinite(x) && x >= 0)) fail(`--${name} must be a comma-separated list of non-negative numbers`);
  return list;
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: {
    lanes: { type: 'string' }, 'length-km': { type: 'string' }, hotspots: { type: 'string' }, 'veh-per-h': { type: 'string' },
    steps: { type: 'string' }, out: { type: 'string' }, plumbing: { type: 'boolean' }, seed: { type: 'string' },
    sumo: { type: 'string' }, netconvert: { type: 'string' } } });
  const plumbing = values.plumbing === true;
  const lanes = values.lanes === undefined ? DEFAULT_LANES : Number(values.lanes);
  const lengthKm = values['length-km'] === undefined ? DEFAULT_LENGTH_KM : Number(values['length-km']);
  const hotspots = parseList(values.hotspots ?? '1', 'hotspots');
  const flows = parseList(values['veh-per-h'] ?? fail('--veh-per-h is required'), 'veh-per-h');
  const steps = Number(values.steps ?? fail('--steps is required'));
  const seed = values.seed === undefined ? DEFAULT_SEED : Number(values.seed);
  if (!Number.isInteger(lanes) || lanes < 1) fail('--lanes must be a positive integer');
  if (!(Number.isFinite(lengthKm) && lengthKm > 0)) fail('--length-km must be positive');
  if (!Number.isSafeInteger(steps) || steps < 1) fail('--steps must be a positive integer');
  if (!Number.isSafeInteger(seed) || seed < 0) fail('--seed must be a non-negative integer');
  if (typeof values.out !== 'string' || values.out === '') fail('--out is required');
  const out = resolve(values.out);
  if (existsSync(join(out, 'cost-probe.json'))) fail(`${join(out, 'cost-probe.json')} exists; choose a new --out`);
  const support = hotspots.map(hotspotSupport);
  const uptime = execFileSync('uptime', { encoding: 'utf8' }).trim();
  const load1 = loadavg()[0];
  if (!plumbing && load1 > LOAD_LIMIT) {
    console.error(`refusing to start: the 1-minute load average is ${load1.toFixed(2)} > ${LOAD_LIMIT} (${uptime})`);
    return 3;
  }
  const sumo = binary('sumo', values.sumo);
  const netconvert = binary('netconvert', values.netconvert);
  const nativeCore = process.env.JUNCTION_NATIVE_CORE ? resolve(process.env.JUNCTION_NATIVE_CORE) : null;
  await mkdir(out, { recursive: true });

  const L = lengthKm * 1000;
  const template = buildFreewayTemplate({ mainline: { design_speed_kph: DESIGN_SPEED_KPH, lanes, length_m: L, road_kind: 'freeway', setting: 'rural',
    speed_limit_mps: SPEED_LIMIT_MPS }, elements: [], vehicle_types: ['car'] });
  const plain = exportSumoPlain(template);
  const netPath = await buildSumoNet({ netconvert, dir: join(out, 'net'), plain });
  const network = parseNet(await readFile(netPath, 'utf8'));

  const runs = [];
  let aborted = null;
  sweep: for (const s of support) {
    if (!s.supported) continue;
    for (const q of flows) {
      if (!plumbing && runs.length > 0 && loadavg()[0] > LOAD_LIMIT) {
        aborted = { before: `h${s.hotspots}-q${q}`, reason: `the 1-minute load average is ${loadavg()[0].toFixed(2)} > ${LOAD_LIMIT}`,
          uptime: execFileSync('uptime', { encoding: 'utf8' }).trim() };
        console.error(`stopping the sweep: ${aborted.reason}`);
        break sweep;
      }
      const dir = join(out, `h${s.hotspots}-q${q}`);
      const run = await runHotspot({ lanes, template, plain, network, netPath, windows: placeWindows(L, s.hotspots), vehPerHour: q, steps, seed, plumbing, sumo, dir });
      runs.push({ hotspots: s.hotspots, ...run });
      console.error(`h${s.hotspots} q${q}: steps ${run.ledger.steps_recorded}/${steps}, S->J ${run.handovers.sumo_to_junction}, J->S ${run.handovers.junction_to_sumo}`
        + `${run.error ? `, error ${run.error.message}` : ''}`);
    }
  }
  const report = {
    probe: 'g12-f0-cosim-cost-probe-v1', created_at: new Date().toISOString(), mode: plumbing ? 'plumbing' : 'timed',
    environment: {
      uptime, load_average_1m: load1, node_version: process.version, behaviour_legacy: null, behaviour_legacy_note: BEHAVIOUR_LEGACY_NOTE,
      binaries: { sumo: { path: sumo, sha256: sha256(sumo) }, netconvert: { path: netconvert, sha256: sha256(netconvert) },
        native_core: nativeCore ? { path: nativeCore, sha256: sha256(nativeCore) } : null }
    },
    settings: { lanes, length_km: lengthKm, design_speed_kph: DESIGN_SPEED_KPH, speed_limit_mps: SPEED_LIMIT_MPS, hotspot_window_m: HOTSPOT_WINDOW_M,
      veh_per_h_per_lane: flows, steps, step_s: SUMO_STEP_S, junction_step_ns: JUNCTION_STEP_NS, seed, leader_headway_s: LEADER_HEADWAY_S,
      netconvert_nondefaults: [...NETCONVERT_NONDEFAULTS], load_guard: plumbing ? 'skipped (--plumbing)' : `1-minute load <= ${LOAD_LIMIT}`,
      lane_changes: 'none: no dashed markings, so no Junction zones and every SUMO lane change restricted to class emergency (F0-T8d)',
      net: { path: netPath, sha256: sha256(netPath), edges: network.edges.size, lanes: network.lanes.size } },
    hotspots: support,
    runs,
    aborted,
    passed: null
  };
  report.passed = aborted === null && probeExitCode(report) === 0;
  await writeFile(join(out, 'cost-probe.json'), `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ out, mode: report.mode, passed: report.passed, hotspots: support.map(({ hotspots, supported }) => ({ hotspots, supported })),
    runs: runs.map((r) => ({ hotspots: r.hotspots, veh_per_h_per_lane: r.veh_per_h_per_lane, steps: r.ledger.steps_recorded, boundary_count: r.boundary_count,
      handovers: r.handovers, ledger_violations: r.ledger.violations.length, peak_sumo_vehicles: r.sumo.peak_vehicles, error: r.error })) }, null, 2));
  return aborted ? 3 : probeExitCode(report);
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => { process.exitCode = code; }, (error) => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
