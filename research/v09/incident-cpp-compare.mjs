// v0.9 Task 19: the G10 comparison on the Puding two-tunnel development event (ledger row g10-puding-tunnels), C++ core with the frozen
// parameter set against SUMO with the same demand. Registered before any run: docs/superpowers/research/2026-12-09-v09-rules-register.md,
// "T19 登記" (T19-1 .. T19-14). No parameter is tuned; the frozen sets are read from research/v09/results/frozen-params-v1.json.
//
// The only data read is the registered event: the field file (puding-complete.json) and the demand file compiled from it (demand.json). The
// result file holds aggregates only (counts, percentages, times, hashes, statuses), no per-minute, per-vehicle or per-tick values.
//
// Commands (repository root, Node 24, SUMO environment active; the two runs go under the heavy lock and thermal-run):
//   node research/v09/incident-cpp-compare.mjs cpp     --demand D.json --work DIR     C++ core, open and closed variant (writes DIR/cpp-*.json, DIR/cpp-*.dump.gz)
//   node research/v09/incident-cpp-compare.mjs sumo    --demand D.json --work DIR     SUMO, open and closed variant (writes DIR/sumo-*.json, DIR/sumo-*.dump.gz)
//   node research/v09/incident-cpp-compare.mjs analyse --demand D.json --field F.json --work DIR --out FILE
//
// Interface layer: both backends are reduced to the same per-tick rows { tick, agents: [[id, section, lane, x_m, speed_mps]], spawned, exited }
// (the dump format of incident-sumo-run.py); one function (traceOf) turns those rows into the inputs of incident-recovery-observer.mjs.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { fileURLToPath } from "node:url";
import { createGunzip, createGzip } from "node:zlib";

import { compareRecoveryTimeline } from "../incident-recovery-observer.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { createSimVdObserver } from "../sim-vd.mjs";
import { ankengBehaviourSet } from "./closed-loop-ankeng.mjs";
import { loadBase } from "./closed-loop-fit.mjs";
import { vtypeOverrides } from "./sumo-ankeng.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = resolve(HERE, "../..");
export const FROZEN = join(HERE, "results", "frozen-params-v1.json");

// ---- registered constants (T19 登記) ----------------------------------------------------------------------------------------------------
export const SEED = 42; // T19-2
export const LEDGER_ROW = "g10-puding-tunnels"; // T19-1
export const CONFIRMATION_TICKS = 300; // T19-7 [assumption]: 60 s at 0.2 s
export const QUEUE_MAX_SPEED_MPS = 2; // T19-8: corridor-incident-recovery-demo.mjs max_speed_mps
export const K511_BOUND_PP = 5; // K-511
const STEP_S = 0.2;
const SECTIONS = ["approach", "controlled", "tail"];
const SITES = { upstream: "VD-N3-N-60.500-M-LOOP", downstream: "VD-N3-N-59.890-M-LOOP" }; // score.py
const CLOSE_MIN = 5, REOPEN_MIN = 30, LENGTH_MIN = 38; // score.py: CLOSE, REOPEN, length
const BAND_FRACTION = 0.9, STREAK = 3; // score.py
const START_MS = Date.parse("2026-09-26T14:30:00+08:00");
const LANES = [0, 1, 2, 3];
const TYPES = ["car", "heavy_vehicle"];
const BOUNDARIES = { upstream: "approach", obstruction: "approach", downstream: "tail" }; // puding-junction.mjs
const NAMES = ["upstream", "downstream"];

const sha256 = data => createHash("sha256").update(data).digest("hex");
const canonical = value => JSON.stringify(value, (_, v) => (v && typeof v === "object" && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).sort(([a], [b]) => (a < b ? -1 : 1))) : v));
const tickOf = seconds => Math.round(seconds / STEP_S);
const fail = message => { throw new Error(`T19: ${message}`); };

// ---- demand and hashes (T19-5) ---------------------------------------------------------------------------------------------------------
export function loadDemand(path) {
  const raw = readFileSync(path);
  const demand = JSON.parse(raw);
  const requestsHash = sha256(JSON.stringify(demand.requests));
  if (requestsHash !== demand.demand_sha256) fail("the demand request list does not hash to demand_sha256");
  return { demand, file_sha256: sha256(raw), requests_sha256: requestsHash, map_spec_sha256: mapSpecHash(demand) };
}
export function mapSpecHash(demand) {
  const { geometry, width_m, speed_mps, vehicles, step_s, duration_s, close_s, reopen_s } = demand;
  return sha256(canonical({ geometry, width_m, speed_mps, vehicles, step_s, duration_s, close_s, reopen_s }));
}

// ---- the Junction scene (the geometry, demand and closure of puding-junction.mjs; the frozen behaviour_set added) -----------------------------
const y = (lane, width) => (1.5 - lane) * width;
const laneId = (section, lane) => `${section}-${lane}`;

export function buildScene(input, variant, behaviourSet) {
  const { geometry, width_m: width, speed_mps: speed } = input;
  const lane = (name, from, to, index, successor) => ({
    id: laneId(name, index), centerline_m: [[from, y(index, width), 0], [to, y(index, width), 0]],
    width_m: width, speed_limit_mps: speed, successors: successor ? [laneId(successor, index)] : [],
    allowed_types: TYPES, road_class: "highway",
  });
  const segments = LANES.flatMap(i => [
    lane("approach", geometry.entry, geometry.obstruction, i, "controlled"),
    lane("controlled", geometry.obstruction, geometry.control_end, i, "tail"),
    lane("tail", geometry.control_end, geometry.exit, i),
  ]);
  const lane_change_zones = LANES.flatMap(i => LANES.filter(j => Math.abs(j - i) === 1).map(j => ({
    id: `approach-${i}-to-${j}`, source_lane_id: laneId("approach", i), target_lane_id: laneId("approach", j),
    source_s_m: [15, geometry.obstruction - 8], target_s_m: [15, geometry.obstruction - 8],
    allowed_types: ["car"], source: "assumed usable approach lane lines",
    gap_policy: "relative-braking-v1", commitment_policy: "progress-v1",
  })));
  const map = { topology_version: "connected-3d-v1", lanes: segments, movements: [], stop_lines: [], signal_groups: [],
    lane_change_zones, destination_groups: [{ id: "north", lane_ids: LANES.map(i => laneId("tail", i)) }] };
  const arrivals = input.requests.map(request => ({
    id: request.id, tick: tickOf(request.time_s), type: request.type,
    start_lane_id: laneId("approach", request.lane), end_lane_id: laneId("tail", request.lane), destination_group_id: "north",
    entry_front_s_m: input.vehicles[request.type].length_m, desired_mps: speed, entry_speed_mps: request.speed_mps,
  }));
  return {
    manifest: { schema_version: "0.1", scenario_id: `puding-${variant}`, site_id: "puding-n3n-60.400",
      coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_S * 1e9, duration_ticks: tickOf(input.duration_s),
      source: { dataset: "MOTC Freeway Bureau traffic database", recording_id: "20260926" },
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", ...(behaviourSet ? { behaviour_set: behaviourSet } : {}) } },
    map, arrivals, closures: variant === "closed" ? [
      { lane_id: "controlled-0", tick: tickOf(input.close_s), until_tick: tickOf(input.reopen_s) },
    ] : [],
  };
}

function detectorBindings(input) {
  const { geometry, width_m: width } = input;
  return [...NAMES, "obstruction"].map(id => ({ id, lanes: LANES.map(i => ({
    id: String(i), lane_id: laneId(BOUNDARIES[id], i),
    line_m: [[geometry[id], y(i, width) - width / 2, 0], [geometry[id], y(i, width) + width / 2, 0]], direction_xy: [1, 0],
  })) }));
}

export function frozenSets(frozenPath = FROZEN) {
  const frozen = JSON.parse(readFileSync(frozenPath, "utf8"));
  const start = JSON.parse(readFileSync(join(HERE, "results", "direct-start.json"), "utf8"));
  const base = loadBase(start);
  return { frozen, behaviourSet: ankengBehaviourSet(base, frozen.junction.x, SEED), sumoOverrides: vtypeOverrides(frozen.sumo.x, "primary") };
}

// ---- reducing frames to the common rows ------------------------------------------------------------------------------------------------
/** Pure. One C++ protocol-1 frame record to the common row. Agents without a lane (not on the road) are skipped. */
export function rowOfFrame(record) {
  const { observation, events = [] } = record;
  const agents = [];
  for (const agent of observation.agents) {
    const match = /^(approach|controlled|tail)-(\d)$/.exec(agent.lane_id ?? "");
    if (!match) continue;
    const [vx, vy, vz = 0] = agent.velocity_mps;
    agents.push([agent.id, SECTIONS.indexOf(match[1]), Number(match[2]), agent.position_m[0], Math.hypot(vx, vy, vz)]);
  }
  return { tick: observation.tick, agents,
    spawned: events.filter(e => e.type === "spawn").map(e => e.agent_id).sort(),
    exited: events.filter(e => e.type === "despawn").map(e => e.agent_id).sort(),
    closed: observation.closed_lane_ids ?? [], events: events.map(e => e.type) };
}

// ---- the common trace (T19-7, T19-8, T19-10) -------------------------------------------------------------------------------------------
/**
 * Pure. rows: [{ tick, agents, spawned, exited }] for ticks 1..N (tick 0 is implied: nothing on the road). requestTicks: the request tick of every
 * demand row. statusOf(tick) -> "open" | "restricted". obstructionX: x of the obstruction line.
 * Returns { trace (observer rows for ticks 0..N), entries (per lane, first-entry ticks into the controlled section), lane_changes }.
 */
export function traceOf(rows, { requestTicks, statusOf, obstructionX, maxSpeedMps = QUEUE_MAX_SPEED_MPS }) {
  const trace = [{ tick: 0, status: statusOf(0), passed: 0, exited: 0, queue: { vehicles: requestTicks.filter(t => t <= 0).length, length_m: 0 } }];
  const sortedRequests = [...requestTicks].sort((a, b) => a - b);
  let requested = 0, admitted = 0, exited = 0, passed = 0;
  const firstEntry = new Map(); // `${lane}:${id}` -> tick, controlled section
  const entries = LANES.map(() => []);
  const laneOf = new Map();
  let laneChanges = 0;
  let previousTick = 0;
  for (const row of rows) {
    if (row.tick !== previousTick + 1) fail(`trace rows are not contiguous at tick ${row.tick}`);
    previousTick = row.tick;
    while (requested < sortedRequests.length && sortedRequests[requested] <= row.tick) requested++;
    admitted += row.spawned.length;
    exited += row.exited.length;
    let queued = 0, tail = 0;
    for (const [id, section, lane, x, speed] of row.agents) {
      if (section === 0) {
        const before = laneOf.get(id);
        if (before !== undefined && before !== lane) laneChanges++;
        laneOf.set(id, lane);
        if (speed <= maxSpeedMps) { queued++; tail = Math.max(tail, obstructionX - x); }
      }
      if (section === 1) {
        const key = `${lane}:${id}`;
        if (!firstEntry.has(key)) {
          firstEntry.set(key, row.tick);
          entries[lane].push(row.tick);
          if (lane === 0) passed++;
        }
      }
    }
    trace.push({ tick: row.tick, status: statusOf(row.tick), passed, exited,
      queue: { vehicles: queued + (requested - admitted), length_m: Math.max(0, tail) } });
  }
  return { trace, entries, lane_changes: laneChanges, requested, admitted, exited };
}

/** Pure. Entries into each controlled lane within [from, to] ticks. */
export function entriesIn(entries, from, to) {
  return entries.map(ticks => ticks.filter(t => t >= from && t <= to).length);
}

// ---- field and model minutes (score.py, ported) ----------------------------------------------------------------------------------------
export function modelFrame(rows) {
  if (!rows || rows.length !== 4 || rows.some(row => !row || row.count === null || row.count === undefined)) return null;
  const count = rows.reduce((s, r) => s + r.count, 0);
  const speedKnown = rows.every(r => !r.count || (r.speed_kmh !== null && r.speed_kmh !== undefined));
  const speed = count && speedKnown ? rows.reduce((s, r) => s + (r.count ? r.count * r.speed_kmh : 0), 0) / count : null;
  return { count, speed_kmh: speed, left_count: rows[0].count };
}

export function bandFlags(rows, control) {
  return rows.map((actual, i) => {
    const ref = control[i];
    return actual && ref && actual.speed_kmh !== null && ref.speed_kmh !== null ? actual.speed_kmh >= BAND_FRACTION * ref.speed_kmh : null;
  });
}

const every = (flags, value) => flags.every(f => f === value);

export function recoveryProxy(rows, control) {
  const flags = bandFlags(rows, control);
  if (every(flags.slice(REOPEN_MIN - STREAK, REOPEN_MIN), true)) return { status: "in_band_before_release", seconds_after_release: null };
  const during = flags.slice(CLOSE_MIN, REOPEN_MIN);
  if (during.some(f => f !== null) && !during.includes(false)) return { status: "no_sampled_speed_deficit", seconds_after_release: null };
  if (!during.includes(false)) return { status: "insufficient_comparable_during_minutes", seconds_after_release: null };
  for (let i = REOPEN_MIN; i <= flags.length - STREAK; i++) {
    if (every(flags.slice(i, i + STREAK), true)) return { status: "observed_speed_proxy", seconds_after_release: (i - REOPEN_MIN) * 60 };
  }
  return { status: "unconfirmed_in_available_minutes", seconds_after_release: null };
}

export function firstLeftPass(laneFrames) {
  let missing = 0;
  for (let i = REOPEN_MIN; i < laneFrames.length; i++) {
    const left = laneFrames[i]?.[0];
    if (!left || left.count === null || left.count === undefined) missing++;
    else if (left.count > 0) {
      const start = (i - REOPEN_MIN) * 60;
      return { status: missing ? "observed_with_prior_gaps" : "observed", minute_start_s: start, prior_missing_minutes: missing };
    }
  }
  return { status: "unobserved", minute_start_s: null, prior_missing_minutes: missing };
}

/** Pure. Cumulative count error and minute WAPE of the model against the field over minutes [begin, end). */
export function residuals(field, model, begin, end) {
  const pairs = [];
  for (let i = begin; i < Math.min(end, field.length, model.length); i++) if (field[i] && model[i]) pairs.push([field[i], model[i]]);
  const actual = pairs.reduce((s, [a]) => s + a.count, 0);
  const simulated = pairs.reduce((s, [, m]) => s + m.count, 0);
  const wape = pairs.reduce((s, [a, m]) => s + Math.abs(a.count - m.count), 0);
  return { minute_pairs: pairs.length, expected_minutes: end - begin, complete_pairs: pairs.length === end - begin,
    observed_count: actual, simulated_count: simulated,
    signed_error_pct: actual ? 100 * (simulated - actual) / actual : null,
    cumulative_error_pct: actual ? 100 * Math.abs(simulated - actual) / actual : null,
    minute_wape_pct: actual ? 100 * wape / actual : null };
}

const stamp = (offsetMinutes, days = 0) => {
  const ms = START_MS + offsetMinutes * 60000 + days * 86400000;
  return new Date(ms + 8 * 3600 * 1000).toISOString().slice(0, -5) + "+08:00";
};

export function fieldSeries(field) {
  const observed = {}, control = {}, lanes = {};
  for (const [name, site] of Object.entries(SITES)) {
    const minutes = field.stations[site]?.minutes ?? fail(`field file has no station ${site}`);
    observed[name] = []; control[name] = []; lanes[name] = [];
    for (let i = 0; i < LENGTH_MIN; i++) {
      const row = minutes[stamp(i)], ref = minutes[stamp(i, -7)];
      observed[name].push(row ? modelFrame(row) : null);
      control[name].push(ref ? modelFrame(ref) : null);
      lanes[name].push(row ?? null);
    }
  }
  return { observed, control, lanes };
}

export function detectorMinutes(minutesByName) {
  return minutesByName; // already { upstream: [4 lanes], downstream: [4 lanes] } per minute
}

/** Pure. Scores one closed run against the field (the downstream and upstream stations). */
export function scoreMinutes(series, closedMinutes) {
  const out = {};
  for (const name of NAMES) {
    const modelLanes = closedMinutes.map(row => row[name]);
    const model = modelLanes.map(modelFrame);
    out[name] = {
      closure: residuals(series.observed[name], model, CLOSE_MIN, REOPEN_MIN),
      after: residuals(series.observed[name], model, REOPEN_MIN, LENGTH_MIN),
      first_left_pass: firstLeftPass(modelLanes),
      speed_recovery_proxy: recoveryProxy(model, series.control[name]),
    };
  }
  return out;
}

/** Pure. K-511: Junction minus SUMO cumulative error in percentage points, and whether it is within the bound. Report only. */
export function k511(junction, sumo) {
  const margin = (j, s) => (j === null || s === null ? null : j - s);
  const row = (a, b) => { const m = margin(a, b); return { junction_pct: a, sumo_pct: b, margin_pp: m, within_bound: m === null ? null : m <= K511_BOUND_PP }; };
  return Object.fromEntries(NAMES.map(name => [name, {
    closure: row(junction[name].closure.cumulative_error_pct, sumo[name].closure.cumulative_error_pct),
    after: row(junction[name].after.cumulative_error_pct, sumo[name].after.cumulative_error_pct),
  }]));
}

// ---- observer ------------------------------------------------------------------------------------------------------------------------------
/** Pure. The observer recovery of a closed trace against its own open reference, with the registered insufficient_data rule (T19-7 iii). */
export function observerRecovery(referenceTrace, closedTrace, closeTick, reopenTick) {
  const result = compareRecoveryTimeline(referenceTrace.map(r => ({ ...r, status: "open" })), closedTrace, { step_ns: STEP_S * 1e9, confirmation_ticks: CONFIRMATION_TICKS });
  const episode = result.episodes[0] ?? null;
  const toS = tick => (tick === null ? null : (tick - reopenTick) * STEP_S);
  return {
    episodes: result.episodes.length,
    status: episode?.status ?? "no_episode",
    label: !episode ? "insufficient_data (no episode)" : episode.status === "recovered" ? "recovered" : `insufficient_data (${episode.status})`,
    close_tick: episode?.close_tick ?? null, reopen_tick: episode?.reopen_tick ?? null,
    first_passage_after_reopen_s: toS(episode?.first_passage_tick ?? null),
    queue_clear_after_reopen_s: toS(episode?.queue_clear_tick ?? null),
    recovery_after_reopen_s: toS(episode?.recovery_tick ?? null),
    recovery_confirmed_after_reopen_s: toS(episode?.recovery_confirmed_tick ?? null),
    peak_queue_vehicles: result.peak_queue_vehicles, peak_queue_length_m: result.peak_queue_length_m, peak_exit_deficit: result.peak_exit_deficit,
    unknown_queue_ticks: result.unknown_queue_ticks, excess_queue_vehicle_seconds: result.excess_queue_vehicle_seconds,
    closure_ticks_expected: [closeTick, reopenTick],
  };
}

/** Pure. T19-10 (a)-(c) from the entries of the closed and open runs; (d) is passed in. */
export function restrictionCheck({ closedEntries, openEntries, closeTick, reopenTick, eventsOk }) {
  const from = closeTick + 1, to = reopenTick - 1;
  const closed = entriesIn(closedEntries, from, to), open = entriesIn(openEntries, from, to);
  const a = closed[0] === 0, b = closed.slice(1).every(n => n > 0), c = open[0] > 0, d = eventsOk === true;
  return { closed_run_entries_per_lane: closed, open_run_entries_per_lane: open, window_ticks: [from, to],
    a_no_entry_into_closed_lane: a, b_other_lanes_carry_traffic: b, c_open_reference_uses_lane: c, d_closure_events_correct: d,
    takes_effect: a && b && c && d,
    failing: Object.entries({ a, b, c, d }).filter(([, v]) => !v).map(([k]) => k) };
}

// ---- running the backends ---------------------------------------------------------------------------------------------------------------
async function writeDump(path, rows) {
  const gz = createGzip({ level: 3 });
  const out = createWriteStream(path);
  const done = pipeline(gz, out);
  for (const row of rows) if (!gz.write(`${JSON.stringify({ tick: row.tick, agents: row.agents, spawned: row.spawned, exited: row.exited })}\n`)) await new Promise(r => gz.once("drain", r));
  gz.end();
  await done;
}

export async function readDump(path) {
  const rows = [];
  const lines = createInterface({ input: createReadStream(path).pipe(createGunzip()), crlfDelay: Infinity });
  for await (const line of lines) if (line) rows.push(JSON.parse(line));
  return rows;
}

async function runCpp({ input, variant, behaviourSet, cli, work }) {
  const scenario = buildScene(input, variant, behaviourSet);
  const folder = join(work, `cpp-${variant}-pkg`);
  rmSync(folder, { recursive: true, force: true });
  await writeCorridorPackage(scenario, folder);
  const detector = createSimVdObserver(scenario, detectorBindings(input));
  const rows = [], events = [];
  const acct = { requested: 0, admitted: 0, completed: 0, active: 0, pending: 0, collisions: 0, teleports: 0, lane_changes_events: 0, missed_exits: 0 };
  const frames = createHash("sha256");
  let last = null;
  await new Promise((resolveRun, rejectRun) => {
    const child = spawn(cli, [folder], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "", failure = null;
    child.stderr.on("data", c => { stderr += c; });
    const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
    lines.on("line", line => {
      if (failure) return;
      try {
        frames.update(line).update("\n");
        const record = JSON.parse(line);
        if (record.type !== "frame") return;
        detector.step(record.observation);
        const row = rowOfFrame(record);
        for (const event of record.events ?? []) {
          switch (event.type) {
            case "arrival_requested": acct.requested++; break;
            case "spawn": acct.admitted++; break;
            case "despawn": if (event.reason !== "route_completed") fail(`unexpected exit reason ${event.reason}`); acct.completed++; break;
            case "collision": acct.collisions++; break;
            case "lane_change_end": acct.lane_changes_events++; break;
            case "missed_exit": acct.missed_exits++; break;
            case "lane_closed": case "lane_reopened": events.push({ type: event.type, lane: event.lane_id, tick: record.observation.tick });
          }
        }
        acct.active = record.observation.agents.length;
        acct.pending = Object.values(record.observation.pending ?? {}).reduce((s, n) => s + n, 0);
        if (acct.requested !== acct.completed + acct.active + acct.pending || acct.admitted !== acct.completed + acct.active) {
          fail(`demand accounting mismatch at tick ${record.observation.tick}`);
        }
        rows.push(row);
        last = { done: record.done, tick: record.observation.tick };
      } catch (error) { failure = error; child.kill("SIGKILL"); }
    });
    child.on("error", rejectRun);
    child.on("close", code => (failure ? rejectRun(failure) : code !== 0 ? rejectRun(new Error(`core exited ${code}: ${stderr.trim()}`)) : resolveRun()));
  });
  if (!last?.done || last.tick !== scenario.manifest.duration_ticks) fail(`the core stopped at ${JSON.stringify(last)}`);
  const minutes = detector.result().map(({ detectors }) => Object.fromEntries(detectors.filter(item => NAMES.includes(item.id))
    .map(({ id, lanes }) => [id, lanes.map(({ volume, speed_kph }) => ({ count: volume, speed_kmh: speed_kph }))])));
  const dumpRows = rows.filter(r => r.tick >= 1);
  await writeDump(join(work, `cpp-${variant}.dump.gz`), dumpRows);
  const statusTicks = rows.filter(r => r.closed.includes("controlled-0")).map(r => r.tick);
  const result = { backend: "junction-cpp", variant, seed: SEED, demand_sha256: input.demand_sha256, accounting: acct,
    closure_events: events, closed_status_ticks: statusTicks.length ? [statusTicks[0], statusTicks.at(-1)] : null,
    package_map_sha256: sha256(readFileSync(join(folder, "map.json"))), frames_sha256: frames.digest("hex"), minutes };
  writeFileSync(join(work, `cpp-${variant}.json`), `${JSON.stringify(result)}\n`);
  rmSync(folder, { recursive: true, force: true });
  return result;
}

function runSumo({ demandPath, variant, overridesPath, work }) {
  const dir = join(work, `sumo-${variant}-work`);
  const dump = join(work, `sumo-${variant}.dump.gz`);
  const python = join(ROOT, ".junction-env", "sumo", "bin", "python");
  const proc = spawnSync(python, [join(HERE, "incident-sumo-run.py"), demandPath, dir, variant, "--vtype-overrides", overridesPath, "--dump", dump, "--seed", String(SEED)],
    { encoding: "utf8", maxBuffer: 1 << 28, env: { ...process.env, PYTHONDONTWRITEBYTECODE: "1" } });
  if (proc.status !== 0) fail(`SUMO ${variant} failed: ${(proc.stderr || "").slice(-600)}`);
  writeFileSync(join(work, `sumo-${variant}.json`), proc.stdout);
  writeFileSync(join(work, `sumo-${variant}.log`), proc.stderr ?? "");
  return JSON.parse(proc.stdout);
}

// ---- analysis ---------------------------------------------------------------------------------------------------------------------------------
async function analyseBackend(backend, { demand, work, closeTick, reopenTick }) {
  const requestTicks = demand.requests.map(r => tickOf(r.time_s));
  const obstructionX = demand.geometry.obstruction;
  const runs = {};
  for (const variant of ["open", "closed"]) {
    const result = JSON.parse(readFileSync(join(work, `${backend}-${variant}.json`), "utf8"));
    const rows = await readDump(join(work, `${backend}-${variant}.dump.gz`));
    runs[variant] = { result, rows };
  }
  // status: the observed closure state for Junction (closed_lane_ids), the schedule for SUMO (lane permission change before step `close`,
  // so the ticks close + 1 .. reopen are closed; read back by the runner).
  // The C++ stream carries the key closed_lane_ids twice in a frame (filled, then an empty array), so a JSON parser keeps the empty one: the
  // observed state is taken from the core's own lane_closed / lane_reopened events instead (closed from the lane_closed frame up to the frame
  // before lane_reopened). Found in T19 by the observer reporting no episode; the core is not changed here.
  const closedAt = runs.closed.result.closure_events?.find(e => e.type === "lane_closed")?.tick;
  const reopenedAt = runs.closed.result.closure_events?.find(e => e.type === "lane_reopened")?.tick;
  const closedStatus = backend === "cpp"
    ? new Set(closedAt !== undefined && reopenedAt !== undefined ? range(closedAt, reopenedAt - 1) : [])
    : new Set(range(closeTick + 1, reopenTick));
  const open = traceOf(runs.open.rows, { requestTicks, statusOf: () => "open", obstructionX });
  const closed = traceOf(runs.closed.rows, { requestTicks, statusOf: t => (closedStatus.has(t) ? "restricted" : "open"), obstructionX });
  const events = runs.closed.result.closure_events;
  const eventsOk = backend === "cpp"
    // The core reports the event in the frame of the step that starts at the scheduled tick (observation tick + 1), as SUMO's permission
    // change before step index `close` shows in the observation after that step. T19 勘誤 (register): the registered text said "= 1500 and 9000".
    ? events.some(e => e.type === "lane_closed" && e.lane === "controlled-0" && e.tick === closeTick + 1) &&
      events.some(e => e.type === "lane_reopened" && e.lane === "controlled-0" && e.tick === reopenTick + 1)
    : runs.closed.result.closure_permission_readback_ok === true;
  return { runs, open, closed, eventsOk, closure_events: events };
}
const range = (a, b) => Array.from({ length: b - a + 1 }, (_, i) => a + i);

export async function analyse({ demandPath, fieldPath, work }) {
  const { demand, file_sha256, requests_sha256, map_spec_sha256 } = loadDemand(demandPath);
  const fieldRaw = readFileSync(fieldPath);
  if (sha256(fieldRaw) !== demand.field_sha256) fail("the demand was compiled from a different field file");
  const field = JSON.parse(fieldRaw);
  const series = fieldSeries(field);
  const closeTick = tickOf(demand.close_s), reopenTick = tickOf(demand.reopen_s);
  const out = { schema: "v09-t19-g10-compare-v1", ledger_row: LEDGER_ROW, seed: SEED, registered: "docs/superpowers/research/2026-12-09-v09-rules-register.md T19 登記", backends: {} };
  const scored = {};
  for (const [label, backend] of [["junction_cpp", "cpp"], ["sumo", "sumo"]]) {
    const a = await analyseBackend(backend, { demand, work, closeTick, reopenTick });
    const closedMinutes = a.runs.closed.result.minutes;
    scored[label] = scoreMinutes(series, closedMinutes);
    const observer = observerRecovery(a.open.trace, a.closed.trace, closeTick, reopenTick);
    const restriction = restrictionCheck({ closedEntries: a.closed.entries, openEntries: a.open.entries, closeTick, reopenTick, eventsOk: a.eventsOk });
    const accounting = (variant) => a.runs[variant].result.accounting;
    out.backends[label] = {
      engine: backend === "cpp" ? "Junction C++ core (junction_core_cli), frozen behaviour_set" : "SUMO 1.28.0, frozen car vType set",
      run_hashes: { demand_sha256: a.runs.closed.result.demand_sha256, demand_file_sha256: a.runs.closed.result.demand_file_sha256 ?? file_sha256,
        open_demand_sha256: a.runs.open.result.demand_sha256,
        realised_network_sha256: backend === "cpp" ? a.runs.closed.result.package_map_sha256 : a.runs.closed.result.road_net_sha256 },
      accounting: { open: accounting("open"), closed: accounting("closed") },
      scores: scored[label], observer_recovery: observer, single_lane_restriction: restriction,
      lane_changes_on_approach: { open: a.open.lane_changes, closed: a.closed.lane_changes },
      closure_events: a.closure_events,
    };
  }
  const { frozen, behaviourSet, sumoOverrides } = frozenSets();
  const cli = process.env.JUNCTION_CORE_CLI;
  out.provenance = {
    frozen_params_file_sha256: sha256(readFileSync(FROZEN)), frozen_junction_x_sha256: frozen.junction.x_sha256, frozen_sumo_x_sha256: frozen.sumo.x_sha256,
    behaviour_set_canonical_sha256: sha256(canonical(behaviourSet)), sumo_vtype_overrides: sumoOverrides,
    applied_junction_entries: behaviourSet.parameter_set.entries.filter(e => TYPES.includes(e.sourceKey)).map(e => `${e.quantity}:${e.sourceKey}`),
    inert_junction_columns: ["gap_motorcycle_m", "headway_motorcycle_s", "acceleration_motorcycle_mps2", "setback_m", "start_head_median_s", "start_car_follower_median_s", "start_motorcycle_follower_median_s"],
    heavy_vehicle_junction: "no entry in the parameter set (class heavy_vehicle, group heavy): C++ defaults",
    heavy_vehicle_sumo: "vType unchanged from the development script",
    core_cli_sha256: cli ? sha256(readFileSync(cli)) : null,
    sumo_version: spawnSync(join(ROOT, ".junction-env", "sumo", "lib", "python3.13", "site-packages", "sumo", "bin", "sumo"), ["--version"], { encoding: "utf8" }).stdout?.split("\n")[0] ?? null,
  };
  out.hash_checks = hashChecks({ demand, file_sha256, requests_sha256, map_spec_sha256, backends: out.backends });
  out.field = { file_sha256: sha256(fieldRaw), demand_file_sha256: file_sha256, demand_sha256: demand.demand_sha256, map_spec_sha256,
    recovery_proxy: Object.fromEntries(NAMES.map(n => [n, recoveryProxy(series.observed[n], series.control[n])])),
    first_left_pass: Object.fromEntries(NAMES.map(n => [n, firstLeftPass(series.lanes[n])])),
    window_totals: Object.fromEntries(NAMES.map(n => [n, { closure: residuals(series.observed[n], series.observed[n], CLOSE_MIN, REOPEN_MIN).observed_count,
      after: residuals(series.observed[n], series.observed[n], REOPEN_MIN, LENGTH_MIN).observed_count }])) };
  out.k511 = k511(scored.junction_cpp, scored.sumo);
  out.recovery_comparison = recoveryComparison(out);
  return out;
}

/** Pure. T19-7: the recovery rows side by side, with the field row insufficient_data unless the field proxy was observed. */
export function recoveryComparison(out) {
  const fieldProxy = out.field.recovery_proxy.downstream;
  const fieldObserved = fieldProxy.status === "observed_speed_proxy";
  return {
    field_speed_recovery_downstream: fieldObserved ? { label: "observed", seconds_after_release: fieldProxy.seconds_after_release } : { label: "insufficient_data", status: fieldProxy.status },
    field_speed_recovery_upstream: out.field.recovery_proxy.upstream.status === "observed_speed_proxy" ? { label: "observed", seconds_after_release: out.field.recovery_proxy.upstream.seconds_after_release } : { label: "insufficient_data", status: out.field.recovery_proxy.upstream.status },
    model_vs_field_comparable: fieldObserved,
    note: fieldObserved ? "field recovery observed; models listed beside it" : "field recovery is insufficient_data, so model recovery times are listed side by side and not compared with the field",
  };
}

export function hashChecks({ demand, file_sha256, requests_sha256, map_spec_sha256, backends }) {
  const j = backends.junction_cpp.run_hashes, s = backends.sumo.run_hashes;
  const checks = {
    demand_sha256_equal: j.demand_sha256 === s.demand_sha256 && j.demand_sha256 === demand.demand_sha256 && j.open_demand_sha256 === demand.demand_sha256 && s.open_demand_sha256 === demand.demand_sha256,
    demand_requests_rehash_equal: requests_sha256 === demand.demand_sha256,
    demand_file_sha256_equal: s.demand_file_sha256 === file_sha256 && (j.demand_file_sha256 === file_sha256),
    map_spec_sha256: map_spec_sha256,
    realised_network_hashes: { junction_map_json: j.realised_network_sha256, sumo_road_net: s.realised_network_sha256, note: "different representations; information only" },
  };
  checks.all_required_equal = checks.demand_sha256_equal && checks.demand_requests_rehash_equal && checks.demand_file_sha256_equal;
  return checks;
}

// ---- CLI -----------------------------------------------------------------------------------------------------------------------------------
async function main(argv) {
  const [command, ...rest] = argv;
  const flag = (name, fallback) => { const at = rest.indexOf(name); return at < 0 ? fallback : rest[at + 1]; };
  const demandPath = resolve(flag("--demand"));
  const work = resolve(flag("--work"));
  mkdirSync(work, { recursive: true });
  const loaded = loadDemand(demandPath);
  if (command === "cpp") {
    const cli = process.env.JUNCTION_CORE_CLI ?? fail("set JUNCTION_CORE_CLI");
    const { behaviourSet } = frozenSets();
    for (const variant of ["open", "closed"]) {
      const result = await runCpp({ input: loaded.demand, variant, behaviourSet, cli, work });
      result.demand_file_sha256 = loaded.file_sha256;
      writeFileSync(join(work, `cpp-${variant}.json`), `${JSON.stringify(result)}\n`);
      console.log(JSON.stringify({ variant, accounting: result.accounting, closure_events: result.closure_events }));
    }
  } else if (command === "sumo") {
    const { sumoOverrides } = frozenSets();
    const overridesPath = join(work, "sumo-vtype-overrides.json");
    writeFileSync(overridesPath, `${JSON.stringify(sumoOverrides)}\n`);
    for (const variant of ["open", "closed"]) {
      const result = runSumo({ demandPath, variant, overridesPath, work });
      console.log(JSON.stringify({ variant, accounting: result.accounting }));
    }
  } else if (command === "analyse") {
    const out = await analyse({ demandPath, fieldPath: resolve(flag("--field")), work });
    writeFileSync(resolve(flag("--out")), `${JSON.stringify(out, null, 1)}\n`);
    console.log(JSON.stringify({ hash_checks: out.hash_checks.all_required_equal, k511: out.k511 }));
  } else fail("Usage: cpp | sumo | analyse");
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  main(process.argv.slice(2)).catch(error => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
