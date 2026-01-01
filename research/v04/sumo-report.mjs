// v0.4 T12: the SUMO comparison report (report only). Junction (the C++ core) against SUMO, used as a black box (the binary and its files,
// never its source), on the diamond and on the F0 entrance and exit. It writes numbers side by side and the semantic differences between
// the two engines. It states no pass, verdict or tolerance anywhere, and `forbiddenKeys` lets a test prove that.
//
//   sumoReport({ type, seeds, dir, sumo, netconvert, cli, window_s?, demand_duration_s?, sides?, reuse? }) -> table
//   type "diamond": the fixture demand (research/g12-interchanges/diamond.json), run on the C++ core by research/v04/interchange-run.mjs.
//   type "f0": the F0 smoke template (one entrance e1, one exit x1, acceleration_lane dead-end) and its smoke flows, run by writeFreewayPackage.
//
// One demand per seed on both sides: the arrivals the C++ run was given are written to SUMO as trips (same id, tick, class, start and end lane,
// same speed factor), so the engines differ in behaviour and not in the vehicles they are handed. SUMO seed k is paired with demand seed k.
// Both sides go through the same measure code (F0 measureSamples, F1 measureInterchange) and the same reduction (`summarise`), over the same
// window (default 600 s). Mean speed, per-lane flow and merge positions are read from the measures' own rows; nothing is fitted or tuned.
// Heavy runs go one at a time: the C++ core first, then SUMO, never together.
import { execFile, spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { basename, delimiter, dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { corridorVehicleFootprint } from "../corridor-world.mjs";
import {
  EQUIVALENCE_SETTINGS, buildEquivalenceNet, demandRealisation, junctionArrivals, junctionMeasureTrips, measureSamples, sumoTripRows
} from "../freeway-equivalence.mjs";
import { buildInterchangeEquivalenceNet, interchangeSumoTripRows } from "../freeway-equivalence-f1.mjs";
import { F1_GAP_NOTES, measureInterchange } from "../freeway-interchange-sumo.mjs";
import { loadInterchangeFixture } from "../freeway-interchange-templates.mjs";
import { sumoSamples } from "../freeway-measures.mjs";
import { writeFreewayPackage } from "../freeway-package.mjs";
import { resolveFreewayRules } from "../freeway-rules.mjs";
import { sumoArgs, sumoTrips, sumoVehicleTypes } from "../freeway-sumo-export.mjs";
import { buildFreewayTemplate, freewayScenario } from "../freeway-template.mjs";
import { evaluateGates } from "./interchange-gates.mjs";
import { buildInterchangeScenario, runInterchange } from "./interchange-run.mjs";

const { STEP_S, STEP_NS, FOLLOWING, LEADER_HEADWAY_S } = EQUIVALENCE_SETTINGS;
const execFileAsync = promisify(execFile);
const here = dirname(fileURLToPath(import.meta.url));

export const REPORT_TYPES = Object.freeze(["diamond", "f0"]);
export const DEFAULT_WINDOW_S = 600; // the T10a run length (6,000 ticks of 0.1 s); both engines are read over the same window
export const F0_DEMAND_DURATION_S = 300; // [choice] the smoke flows (research/g12-equivalence/smoke-demand.json) kept, their 60 s lengthened so each ramp has dozens of vehicles
const Q4_BASIS = "reference_station";

// ---------------------------------------------------------------------------------------------------------------
// Semantic differences between the two engines. The first group is what F1 recorded (docs/superpowers/research/2026-11-28-g12-f1-results/,
// F1_GAP_NOTES, F0 structural gaps); the last two ids named v04 are what v0.4 found. `applies_to` says which cases of this report each reaches.

export const SEMANTIC_DIFFERENCES = Object.freeze([
  { id: "F1:lane-limit-semantics", source: "F1 final-gate, provenance; F1-C6", applies_to: ["diamond", "f0"], note: F1_GAP_NOTES["F1:lane-limit-semantics"] },
  { id: "F1:terminal-yellow-rules", source: "F1 final-gate", applies_to: ["diamond"], note: F1_GAP_NOTES["F1:terminal-yellow-rules"] },
  { id: "F1:terminal-internal-lanes", source: "F1 final-gate", applies_to: ["diamond"], note: F1_GAP_NOTES["F1:terminal-internal-lanes"] },
  { id: "F1:end-merge-no-sumo-form", source: "F1 final-gate; F0 R26", applies_to: [], note: `${F1_GAP_NOTES["F1:end-merge-no-sumo-form"]} Neither case of this report has an end-merge (the diamond and F0 use dead-end acceleration lanes); the gap is listed because F1 recorded it for the trumpet, the directional Y and the basketweave.` },
  { id: "F1-C11", source: "F1 equivalence-plan section 4 (F1-C11)", applies_to: [], note: "In the collector-distributor cloverleaf the engine plans at most four required transfers per vehicle, so the CD exit flows leave only from mainline lane 0 and the inner-lane exits are not compared. Not a case of this report; listed because F1 recorded it as a semantic difference." },
  { id: "F1-C13", source: "F1 equivalence-plan section 4 (F1-C13)", applies_to: [], note: "F1 lowered the cloverleaf, cloverleaf_cd, stack and turbine equivalence demand to 12,000 veh/h (from 15,200 and 13,600) so both engines could load it. Not a case of this report; listed because F1 recorded it." },
  { id: "F0-T11h:insertion-admission", source: "F0 structural gap engine:insertion-admission", applies_to: ["diamond", "f0"], note: "Entrance admission differs: Junction admits a blocked vehicle below its requested speed, down to 0 m/s after a delay; SUMO delays the insertion and keeps the speed. This biases the upstream flow and speed of the first interval on each side." },
  { id: "F-05:keep-right", source: "F0 structural gap F-05:keep-right-not-built", applies_to: ["diamond", "f0"], note: "SUMO's lane change model keeps lcKeepRight 1.0 and lcSpeedGainRight 0.1 active, so SUMO vehicles change lane inside and outside the zones for reasons Junction has no rule for (no voluntary keep-right in the C++ core). Lane-change positions on the SUMO side include these." },
  { id: "G12-D8:missed-exit-continuation", source: "F0 structural gap; F1 R31", applies_to: ["diamond", "f0"], note: "The arrivals carry no missed_exit_end_lane_id: a vehicle that cannot make its exit transfer waits for it (Junction at its hold point, SUMO on its wrong lane). Neither side takes a missed-exit continuation here." },
  { id: "harness:car-following", source: "this report", applies_to: ["diamond", "f0"], note: "Junction follows with leader-braking-v1 at a 1 s leader headway; SUMO uses its own car-following model with tau 1 s, sigma 0 and the Junction vehicle profiles for acceleration, deceleration, length, width and minimum gap (sumoVehicleTypes). The two models are not the same law; the comparison reads their outputs." },
  { id: "harness:speed-factor", source: "this report", applies_to: ["diamond", "f0"], note: "The diamond fixture demand carries no speed spread (every vehicle has factor 1, entry speed the entry lane limit, desired speed the highest limit on its route). The F0 case draws the F0 speed factor (R10, an unfitted SUMO default used only for comparison) and hands the same factor to both sides." },
  { id: "v04:dead-end-acceleration-lanes", source: "v0.4 T10a, section 1 (rules.acceleration_lane dead-end)", applies_to: ["diamond", "f0"], note: "In v0.4 every entrance in these cases is a parallel acceleration lane that ends in a dead end, with a required lane change (zones <carriageway>-req-e<n> in the diamond). The C++ core makes the vehicle find a gap and change lane before the lane ends; SUMO changes lane under its own rules, and netconvert frees some change prohibitions near dead ends (F0-T8f). Merge positions are where each engine's lane change happens under different rules, not one rule measured twice." },
  { id: "v04:trumpet-exclusive-merge-hold", source: "v0.4 T10a, section 3 (merge probe)", applies_to: [], note: "The trumpet connector (a_to_c and b_to_c into SP-out) is an exclusive end-merge with a 35 m hold (CONFLUENCE_HOLD_M), which discharges about one car per 6 s and so caps that connector at about 600 veh/h (measured 603 veh/h in the T10a merge probe). SUMO has no documented form for it (F1:end-merge-no-sumo-form), so the trumpet is not compared here; a trumpet flow above 600 veh/h on one connector would differ between the engines for this reason alone." },
  { id: "v04:diamond-exit-transfer-stalls", source: "v0.4 T10a, section 3 (gate A4)", applies_to: ["diamond"], note: "On the C++ core the diamond has exit-transfer stalls: cars wait at the hold point of an exit transfer (wait reason required_lane_change) for more than 60 s and the cars behind them queue (T10a gate A4 fails on the diamond; per-seed counts are in per_seed.junction_cpp[].exit_transfer_stalls). A parallel task (T10c) is adding missed-exit continuations; the numbers in this report are those of the commit in provenance.core_commit and move when that lands." }
]);

// ---------------------------------------------------------------------------------------------------------------
// No verdict anywhere.

const FORBIDDEN_KEY = /pass|verdict|toleran|within|equivalen|agree|accept|fail|\bok\b/i;
/** The paths of every key, at any depth, whose name reads as a pass, verdict or tolerance field. An empty list is the property the report must have. */
export function forbiddenKeys(value, path = "") {
  if (Array.isArray(value)) return value.flatMap((item, i) => forbiddenKeys(item, `${path}[${i}]`));
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, child]) => {
    const at = path === "" ? key : `${path}.${key}`;
    return [...(FORBIDDEN_KEY.test(key) ? [at] : []), ...forbiddenKeys(child, at)];
  });
}

// ---------------------------------------------------------------------------------------------------------------
// Reduction of one side and one seed (the same code for both engines).

const finite = x => typeof x === "number" && Number.isFinite(x);
const mean = list => list.reduce((n, x) => n + x, 0) / list.length;
const round = (x, d = 6) => (finite(x) ? Math.round(x * 10 ** d) / 10 ** d : x);

/** station_counts rows -> one row per (lane, section) over all intervals: count, flow_veh_h over the window, count-weighted mean speed. */
function laneRows(stationCounts, window_s) {
  const cells = new Map();
  for (const row of stationCounts) {
    const key = `${row.lane_id}|${row.section ?? "mid"}`;
    const cell = cells.get(key) ?? { key, lane_id: row.lane_id, section: row.section ?? null, count: 0, sum: 0 };
    cell.count += row.count;
    if (row.count > 0) cell.sum += row.mean_speed_mps * row.count;
    cells.set(key, cell);
  }
  return [...cells.values()].sort((a, b) => (a.key < b.key ? -1 : 1)).map(c => ({
    key: c.key, lane_id: c.lane_id, section: c.section, count: c.count,
    flow_veh_h: round(c.count / (window_s / 3600), 3), mean_speed_mps: c.count > 0 ? round(c.sum / c.count) : null
  }));
}

/** `result` is a measureSamples or measureInterchange result; `samples` are the same side's samples; `roles` maps a lane id to its element_role. */
export function summarise({ side, seed, window_s, admitted, result, samples, roles, engine = {} }) {
  const inWindow = samples.filter(s => s.t_s <= window_s + 1e-9);
  const lanes = laneRows(result.station_counts, window_s);
  const weighted = rows => {
    const n = rows.reduce((a, r) => a + r.count, 0);
    return n > 0 ? round(rows.reduce((a, r) => a + r.mean_speed_mps * r.count, 0) / n) : null;
  };
  const through = lanes.filter(r => roles.get(r.lane_id) === "through");
  const ids = new Set(inWindow.map(s => s.id));
  const lastSeen = new Map();
  for (const s of inWindow) lastSeen.set(s.id, Math.max(lastSeen.get(s.id) ?? 0, s.t_s));
  const zones = {};
  for (const c of result.crossings) {
    if (c.zone_interval_id === null || c.zone_interval_id === undefined) continue;
    const zone = (zones[c.zone_interval_id] ??= { n: 0, reference_s_m: [] });
    zone.n += 1;
    if (finite(c.reference_s_m)) zone.reference_s_m.push(round(c.reference_s_m, 3));
  }
  return {
    side, seed, window_s, admitted, inserted: ids.size, active_at_end: [...lastSeen.values()].filter(t => t >= window_s - 0.5).length,
    mean_speed_mps_samples: inWindow.length > 0 ? round(mean(inWindow.map(s => s.speed_mps))) : null,
    mean_speed_mps_stations: weighted(lanes),
    through_mean_speed_mps_stations: weighted(through),
    lanes,
    merge_fractions: result.merge_fractions.map(m => round(m.fraction, 4)),
    zones,
    ...engine
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Assembly: seeds -> table. Rows hold numbers for both sides and their plain difference.

function stats(values) {
  const v = values.filter(finite);
  if (v.length === 0) return { mean: null, sd: null, n: 0, min: null, max: null };
  const m = mean(v);
  const sd = v.length > 1 ? Math.sqrt(v.reduce((a, x) => a + (x - m) ** 2, 0) / (v.length - 1)) : null;
  return { mean: round(m), sd: round(sd), n: v.length, min: Math.min(...v), max: Math.max(...v) };
}
const median = list => { const s = [...list].sort((a, b) => a - b); const h = s.length >> 1; return s.length === 0 ? null : s.length % 2 ? s[h] : (s[h - 1] + s[h]) / 2; };
const pooled = lists => {
  const all = lists.flat();
  return all.length === 0 ? { n: 0, mean: null, median: null, min: null, max: null } : { n: all.length, mean: round(mean(all)), median: round(median(all)), min: Math.min(...all), max: Math.max(...all) };
};

function row(measure, scope, cpp, sumo) {
  const a = stats(cpp);
  const b = stats(sumo);
  return { measure, scope, junction_cpp: a, sumo: b, junction_minus_sumo: a.mean !== null && b.mean !== null ? round(a.mean - b.mean) : null };
}

export function assembleReport({ type, seeds, window_s, summaries, provenance = {}, demand = null, notes = [] }) {
  const cpp = summaries.cpp ?? [];
  const sumo = summaries.sumo ?? [];
  const rows = [];
  for (const measure of ["mean_speed_mps_samples", "mean_speed_mps_stations", "through_mean_speed_mps_stations", "inserted", "active_at_end"]) {
    rows.push(row(measure, "all", cpp.map(s => s[measure]), sumo.map(s => s[measure])));
  }
  rows.push(row("merge_count", "all acceleration lanes", cpp.map(s => s.merge_fractions.length), sumo.map(s => s.merge_fractions.length)));
  rows.push(row("merge_fraction_mean", "all acceleration lanes", cpp.map(s => (s.merge_fractions.length ? mean(s.merge_fractions) : null)),
    sumo.map(s => (s.merge_fractions.length ? mean(s.merge_fractions) : null))));
  const laneKeys = [...new Set([...cpp, ...sumo].flatMap(s => s.lanes.map(l => l.key)))].sort();
  for (const key of laneKeys) {
    const pick = (list, field) => list.map(s => s.lanes.find(l => l.key === key)?.[field] ?? null);
    rows.push(row("lane_flow_veh_h", key, pick(cpp, "flow_veh_h"), pick(sumo, "flow_veh_h")));
    rows.push(row("lane_mean_speed_mps", key, pick(cpp, "mean_speed_mps"), pick(sumo, "mean_speed_mps")));
  }
  const zoneKeys = [...new Set([...cpp, ...sumo].flatMap(s => Object.keys(s.zones)))].sort();
  for (const zone of zoneKeys) {
    rows.push(row("zone_lane_changes", zone, cpp.map(s => s.zones[zone]?.n ?? 0), sumo.map(s => s.zones[zone]?.n ?? 0)));
    const ref = list => list.map(s => (s.zones[zone]?.reference_s_m.length ? mean(s.zones[zone].reference_s_m) : null));
    rows.push(row("zone_lane_change_mean_reference_s_m", zone, ref(cpp), ref(sumo)));
  }
  return {
    type, seeds, window_s, provenance, demand, notes,
    merge_positions: { unit: "fraction of the acceleration lane length (0 at its start, 1 at its end), pooled over seeds", junction_cpp: pooled(cpp.map(s => s.merge_fractions)), sumo: pooled(sumo.map(s => s.merge_fractions)) },
    rows,
    per_seed: { junction_cpp: cpp, sumo },
    semantic_differences: SEMANTIC_DIFFERENCES
  };
}

// ---------------------------------------------------------------------------------------------------------------
// Tools.

export function findTool(name) {
  const dirs = [...(process.env.SUMO_HOME ? [join(process.env.SUMO_HOME, "bin")] : []), join(process.cwd(), ".junction-env", "sumo", "bin"), ...(process.env.PATH ?? "").split(delimiter)];
  return dirs.map(d => join(d, name)).find(f => existsSync(f)) ?? null;
}

async function git(dirPath, args) {
  try { return (await execFileAsync("git", ["-C", dirPath, ...args])).stdout.trim(); } catch { return null; }
}

async function provenanceOf({ sumo, cli }) {
  let sumo_version = null;
  try { sumo_version = (await execFileAsync(sumo, ["--version"])).stdout.split("\n")[0].trim(); } catch { /* version stays null */ }
  return {
    sumo_version, sumo_binary: sumo, core_cli: cli,
    core_commit: await git(dirname(cli), ["rev-parse", "HEAD"]), core_subject: await git(dirname(cli), ["log", "-1", "--format=%s"]),
    report_commit: await git(here, ["rev-parse", "HEAD"])
  };
}

// ---------------------------------------------------------------------------------------------------------------
// The C++ stream (F0 packages; the diamond goes through runInterchange).

async function streamCli(cli, manifestPath) {
  const child = spawn(cli, [manifestPath], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += chunk; });
  const closed = new Promise(done => child.on("close", code => done(code)));
  const out = { frames: [], events: [], end_reason: null, step_s: STEP_S };
  for await (const text of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    if (!text) continue;
    const rowJson = JSON.parse(text);
    if (rowJson.type === "scene") { out.step_s = rowJson.manifest.step_ns / 1e9; continue; }
    if (rowJson.type !== "frame") continue;
    const { tick } = rowJson.observation;
    out.frames.push({ tick, agents: rowJson.observation.agents.filter(a => a.valid !== false).map(a => ({
      id: a.id, type: a.type, lane_id: a.lane_id ?? null, position_m: a.position_m,
      speed_mps: Array.isArray(a.velocity_mps) ? Math.hypot(...a.velocity_mps) : Number.NaN })) });
    for (const event of rowJson.events) out.events.push({ tick, ...event });
    if (rowJson.done) out.end_reason = rowJson.end_reason;
  }
  const code = await closed;
  if (code !== 0) throw new Error(`junction_core_cli exited with ${code}: ${stderr.trim()}`);
  return out;
}

const eventCounts = events => {
  const counts = new Map();
  for (const e of events) counts.set(e.type, (counts.get(e.type) ?? 0) + 1);
  return [...counts].sort(([a], [b]) => (a < b ? -1 : 1)).map(([event, count]) => ({ event, count }));
};

const cppSamples = (frames, step_s) => frames.flatMap(frame => frame.agents.filter(a => Array.isArray(a.position_m)).map(a => ({
  t_s: round(frame.tick * step_s, 6), id: a.id, type: a.type, x: a.position_m[0], y: a.position_m[1], z: a.position_m[2] ?? 0, speed_mps: a.speed_mps, lane_id: a.lane_id })));

// ---------------------------------------------------------------------------------------------------------------
// SUMO, driven as a black box: types, trips and arguments from the project's exporter; FCD out; samples back.

function fcdZ(fcdXml) {
  const out = [];
  for (const m of fcdXml.matchAll(/<timestep\s([^>]*)>|<vehicle\s([^>]*?)\/?>/g)) {
    if (m[2] === undefined) continue;
    const z = m[2].match(/\bz="([^"]*)"/);
    out.push(z ? Number(z[1]) : 0);
  }
  return out;
}

async function runSumo({ net, plain, rows, classes, speed_limit_mps, seed, end_s, dir, sumo }) {
  await mkdir(dir, { recursive: true });
  const files = { types: join(dir, "types.rou.xml"), trips: join(dir, "trips.rou.xml"), fcd: join(dir, "fcd.xml"), collisions: join(dir, "collisions.xml"),
    statistics: join(dir, "stats.xml"), tripinfo: join(dir, "tripinfo.xml") };
  await writeFile(files.types, sumoVehicleTypes(classes, { tau_s: LEADER_HEADWAY_S, max_speed_mps: 2 * speed_limit_mps }));
  await writeFile(files.trips, sumoTrips(rows));
  const args = [...sumoArgs({ net, routes: `${files.types},${files.trips}`, seed, end_s, fcd: files.fcd, collisions: files.collisions,
    statistics: files.statistics, sumo_overtake_right: true }), "--tripinfo-output", files.tripinfo];
  try {
    await execFileAsync(sumo, args, { maxBuffer: 64 * 1024 * 1024 });
  } catch (e) {
    throw new Error(`sumo failed for seed ${seed}: ${e.stderr || e.message}`);
  }
  const fcdXml = await readFile(files.fcd, "utf8");
  const stats = await readFile(files.statistics, "utf8");
  const collisionsXml = await readFile(files.collisions, "utf8");
  const lengths = Object.fromEntries(classes.map(c => [c, corridorVehicleFootprint(c).length_m]));
  const zs = fcdZ(fcdXml);
  const samples = sumoSamples(fcdXml, lengths, { lane_table: plain.lane_table }).map((s, i) => ({ ...s, z: zs[i] }));
  const teleports = Number(stats.match(/<teleports\s[^>]*?(?:total|number)="(\d+)"/)?.[1] ?? Number.NaN);
  const out = { samples, sumo_collisions: (collisionsXml.match(/<collision\s/g) ?? []).length, sumo_teleports: teleports };
  await Promise.all(Object.values(files).map(f => rm(f, { force: true }))); // the FCD file is large: nothing of the run is kept
  return out;
}

// ---------------------------------------------------------------------------------------------------------------
// The two cases. Each returns { run(side, seed) -> summary } after building its shared inputs once.

const roleMap = lanes => new Map(lanes.map(l => [l.id, l.element_role]));

async function diamondCase({ dir, sumo, netconvert, cli, window_s }) {
  const type = "diamond";
  const { ic } = buildInterchangeScenario({ type, seed: 1 });
  const fixture = loadInterchangeFixture(type);
  const spec = {
    duration_s: fixture.demand.duration_s, speed_limit_mps: Math.max(...ic.carriageways.map(c => c.params.mainline.speed_limit_mps)),
    flows: fixture.demand.flows.map(f => ({ entry_lane_id: f.entry_lane_id, exit_lane_id: f.exit_lane_id, veh_per_h: f.veh_per_h, composition: { [f.type]: 1 } }))
  };
  const roles = roleMap(ic.map.lanes);
  const duration_ticks = Math.round(window_s / STEP_S);
  let netInfo = null;
  const net = async () => (netInfo ??= await buildInterchangeEquivalenceNet(ic, spec, { netconvert, dir: join(dir, "net-diamond") }));
  const tripsOf = arrivals => arrivals.map(a => ({ id: a.id, tick: a.tick, type: a.type, start_lane_id: a.start_lane_id, end_lane_id: a.end_lane_id, speed_factor: 1 }));
  const measureTrips = (trips, built) => {
    const sumoSide = interchangeSumoTripRows(spec, trips, built.plain);
    return { rows: sumoSide.rows, junction: trips.map((t, n) => ({ id: t.id, start_lane_id: t.start_lane_id, end_lane_ids: [t.end_lane_id], keep_right_end_lane_ids: sumoSide.measure_trips[n].end_lane_ids })), sumo: sumoSide.measure_trips };
  };
  return {
    demand: { source: "research/g12-interchanges/diamond.json demand", duration_s: spec.duration_s, flows: spec.flows.length, veh_per_h: spec.flows.reduce((n, f) => n + f.veh_per_h, 0), speed_factor: 1 },
    async run(side, seed) {
      const built = await net();
      if (side === "cpp") {
        const run = await runInterchange({ type, seed, duration_ticks, cli });
        const trips = tripsOf(run.arrivals);
        const mt = measureTrips(trips, built);
        const samples = cppSamples(run.frames, run.step_s);
        const result = measureInterchange(samples, ic, mt.junction, { side: "junction", seed, freed_pieces: built.freed_pieces, structural_lanes: built.plain.structural_lanes });
        const gates = evaluateGates({ ...run, repeat_hash: run.hash }, { through_lane_ids: run.through_lane_ids });
        return summarise({ side: "cpp", seed, window_s, admitted: run.arrivals.length, result, samples, roles, engine: {
          end_reason: run.end_reason, events: eventCounts(run.events),
          exit_transfer_stalls: { stalls_over_60_s: gates.A4.stalls.length, exempt_queue_episodes: gates.A4.exempt.length,
            completed: gates.completion.completed, admitted: gates.completion.admitted, still_on_network_at_end: gates.completion.admitted - gates.completion.completed } } });
      }
      const { arrivals } = buildInterchangeScenario({ type, seed, duration_ticks }).scenario;
      const trips = tripsOf(arrivals);
      const mt = measureTrips(trips, built);
      const out = await runSumo({ net: built.net, plain: built.plain, rows: mt.rows, classes: [...new Set(trips.map(t => t.type))].sort(), speed_limit_mps: spec.speed_limit_mps, seed, end_s: window_s, dir: join(dir, `sumo-diamond-${seed}`), sumo });
      const result = measureInterchange(out.samples, ic, mt.sumo, { side: "sumo", seed, freed_pieces: built.freed_pieces, structural_lanes: built.plain.structural_lanes });
      return summarise({ side: "sumo", seed, window_s, admitted: arrivals.length, result, samples: out.samples, roles, engine: { sumo_collisions: out.sumo_collisions, sumo_teleports: out.sumo_teleports } });
    }
  };
}

async function f0Case({ dir, sumo, netconvert, cli, window_s, demand_duration_s }) {
  const fixture = JSON.parse(await readFile(join(here, "..", "g12-equivalence", "smoke-template.json"), "utf8"));
  const demandFile = JSON.parse(await readFile(join(here, "..", "g12-equivalence", "smoke-demand.json"), "utf8"));
  const { _comment, ...demand } = demandFile;
  const spec = { ...demand, duration_s: demand_duration_s };
  const template = buildFreewayTemplate(fixture.params, resolveFreewayRules(fixture.rules), { equivalence: true });
  const roles = roleMap(template.map.lanes);
  const duration_ticks = Math.round(window_s / STEP_S);
  let netInfo = null;
  const net = async () => (netInfo ??= await buildEquivalenceNet(template, spec, { netconvert, dir: join(dir, "net-f0") }));
  return {
    demand: { source: "research/g12-equivalence/smoke-demand.json flows, template smoke-template.json", duration_s: demand_duration_s, flows: spec.flows.length, veh_per_h: spec.flows.reduce((n, f) => n + f.veh_per_h, 0), speed_factor: "R10 draw, shared by both sides" },
    async run(side, seed) {
      const built = await net();
      const trips = demandRealisation(spec, "junction", seed, { template }); // one realisation for both sides
      if (side === "cpp") {
        const arrivals = junctionArrivals(template, spec, trips);
        const scenario = freewayScenario(template, { arrivals, duration_ticks, step_ns: STEP_NS, seed, closed_loop: { following: FOLLOWING, leader_headway_s: LEADER_HEADWAY_S } });
        const pkg = join(dir, `pkg-f0-${seed}`);
        const manifest = await writeFreewayPackage(scenario, pkg, { cli });
        let stream;
        try { stream = await streamCli(cli, manifest); } finally { await rm(pkg, { recursive: true, force: true }); }
        const samples = cppSamples(stream.frames, stream.step_s);
        const result = measureSamples(samples, template, junctionMeasureTrips(template, spec, trips), { side: "junction", seed, freed_pieces: built.freed_pieces, q4_position_basis: Q4_BASIS });
        return summarise({ side: "cpp", seed, window_s, admitted: arrivals.length, result, samples, roles, engine: { end_reason: stream.end_reason, events: eventCounts(stream.events) } });
      }
      const { rows, measure_trips } = sumoTripRows(template, spec, trips, built.plain);
      const classes = [...new Set(spec.flows.flatMap(f => Object.entries(f.composition).filter(([, s]) => s > 0).map(([c]) => c)))].sort();
      const out = await runSumo({ net: built.net, plain: built.plain, rows, classes, speed_limit_mps: spec.speed_limit_mps, seed, end_s: window_s, dir: join(dir, `sumo-f0-${seed}`), sumo });
      const result = measureSamples(out.samples, template, measure_trips, { side: "sumo", seed, freed_pieces: built.freed_pieces, q4_position_basis: Q4_BASIS });
      return summarise({ side: "sumo", seed, window_s, admitted: trips.length, result, samples: out.samples, roles, engine: { sumo_collisions: out.sumo_collisions, sumo_teleports: out.sumo_teleports } });
    }
  };
}

const casesByType = { diamond: diamondCase, f0: f0Case };

/**
 * The comparison table for one case. `sides` picks which engine runs in this call (so the heavy runs can be split into separate, separately
 * temperature-guarded commands); every per-seed summary is written to `dir` and a later call with `reuse` reads it back instead of running.
 */
export async function sumoReport({ type, seeds, dir, sumo = findTool("sumo"), netconvert = findTool("netconvert"), cli = process.env.JUNCTION_CORE_CLI,
  window_s = DEFAULT_WINDOW_S, demand_duration_s = F0_DEMAND_DURATION_S, sides = ["cpp", "sumo"], reuse = true } = {}) {
  if (!REPORT_TYPES.includes(type)) throw new Error(`type must be one of ${REPORT_TYPES.join(", ")}`);
  if (!Array.isArray(seeds) || seeds.length === 0 || !seeds.every(Number.isInteger)) throw new Error("seeds must be a non-empty array of integers");
  if (typeof dir !== "string" || dir === "") throw new Error("dir is required");
  if (!sumo || !netconvert) throw new Error("sumo and netconvert are required ($SUMO_HOME/bin, .junction-env/sumo/bin or PATH)");
  if (!cli) throw new Error("the C++ CLI is required (JUNCTION_CORE_CLI)");
  const root = resolve(dir);
  await mkdir(root, { recursive: true });
  const kase = await casesByType[type]({ dir: root, sumo, netconvert, cli, window_s, demand_duration_s });
  const summaries = { cpp: [], sumo: [] };
  for (const side of ["cpp", "sumo"]) {
    for (const seed of seeds) {
      const file = join(root, `${type}-${side}-seed${seed}.json`);
      if (reuse && existsSync(file)) { summaries[side].push(JSON.parse(await readFile(file, "utf8"))); continue; }
      if (!sides.includes(side)) continue;
      const summary = await kase.run(side, seed);
      await writeFile(file, `${JSON.stringify(summary)}\n`);
      summaries[side].push(summary);
    }
  }
  return assembleReport({ type, seeds, window_s, summaries, provenance: await provenanceOf({ sumo, cli }), demand: kase.demand,
    notes: [
      "Report only. No pass, verdict or tolerance is stated: the table gives each side's numbers and their plain difference.",
      "Both engines see the same vehicles: the arrivals of the C++ run are the SUMO trips. SUMO seed k is paired with demand seed k.",
      "lane_flow_veh_h counts station-line crossings over the window divided by the window length; the window is longer than the demand, so it includes the drain.",
      "Merge position is the fraction of the acceleration lane at which a vehicle's last crossing out of it happens (F0 measures, reference_station basis)."
    ] });
}

// ---------------------------------------------------------------------------------------------------------------
// CLI: node research/v04/sumo-report.mjs --type diamond|f0 --seeds 1,2,3,4 --dir <work dir> [--sides cpp|sumo|cpp,sumo] [--out report.json]

async function main(argv) {
  const { parseArgs } = await import("node:util");
  const { values } = parseArgs({ args: argv, options: { type: { type: "string" }, seeds: { type: "string" }, dir: { type: "string" }, sides: { type: "string" }, out: { type: "string" }, window: { type: "string" }, demand: { type: "string" } } });
  if (!values.type || !values.seeds || !values.dir) throw new Error("usage: node research/v04/sumo-report.mjs --type diamond|f0 --seeds 1,2,3,4 --dir <dir> [--sides cpp,sumo] [--out report.json]");
  const report = await sumoReport({ type: values.type, seeds: values.seeds.split(",").map(Number), dir: values.dir, sides: (values.sides ?? "cpp,sumo").split(","),
    ...(values.window && { window_s: Number(values.window) }), ...(values.demand && { demand_duration_s: Number(values.demand) }) });
  if (values.out) await writeFile(values.out, `${JSON.stringify(report, null, 2)}\n`);
  process.stdout.write(`${report.type}: ${report.per_seed.junction_cpp.length} C++ seeds, ${report.per_seed.sumo.length} SUMO seeds, ${report.rows.length} rows\n`);
}

if (process.argv[1] && basename(process.argv[1]) === "sumo-report.mjs") {
  main(process.argv.slice(2)).catch(e => { process.stderr.write(`${e.stack ?? e.message}\n`); process.exitCode = 1; });
}
