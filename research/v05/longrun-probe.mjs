// v0.5 Task 2a: long-distance probe of the C++ core. Measurement only: it adds no model value, tunes nothing and changes nothing in
// the core. Questions Q1 to Q5 are written in docs/superpowers/research/2026-12-09-v05-longrun-probe.md before the first run.
//   Q1  cost of a full-load microscopic freeway at 10, 50, 100 km          case "cost"   (the region-cost method, plus peak RSS)
//   Q2  mid-run arrivals on a synchronous boundary                          case "entry"  (a: occupied position; b: s_m reference point)
//   Q3  one 500 km map: load time, RSS, station error                       case "load"
//   Q4  frame bytes and JS parse cost with a ~100-car window                case "window"
//   Q5  core RSS over simulated time (20 km, full load, natural exits)      case "rss"
// Every case prints one JSON line. Constants are the register's fixtures (K-30 to K-32), not chosen after a run:
//   28 veh/km/lane and 25 m/s entry speed, 3 lanes, lengths 10, 50, 100 and 500 km, core-RSS road 20 km, 1,000, 2,000 and 4,000 s.
// Run each case under `thermal-run 12 82 v05t2a -- node research/v05/longrun-probe.mjs --case ...` (research/v05/longrun-probe-run.sh).
import { spawn } from "node:child_process";
import { closeSync, mkdirSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";
import { CoreDriver, procKiB } from "./core-driver.mjs";

export const DENSITY_PER_KM_LANE = 28;   // K-30
export const ENTRY_MPS = 25;             // K-30
export const STEP_HZ = 10;
export const RSS_ABORT_MIB = 8192;       // task rule: abort a run above 8 GB
const KIB_PER_MIB = 1024;
const round = (value, digits) => (Number.isFinite(value) ? +value.toFixed(digits) : value);

export const laneIdsOf = lanes => Array.from({ length: lanes }, (_, index) => `through-${index}`);

// The package: a straight one-direction freeway (F0 template, 3 lanes by default). `synchronous` adds the keys the stdin boundary needs.
export async function longScenario({ length_m, lanes = 3, duration_ticks, arrivals = [], closed_loop = {}, synchronous = true }) {
  const { buildFreewayTemplate, freewayScenario } = await import("../freeway-template.mjs");
  const mainline = { design_speed_kph: 100, lanes, length_m, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
  const template = buildFreewayTemplate({ mainline, elements: [], vehicle_types: ["car"] });
  return freewayScenario(template, { arrivals, duration_ticks, seed: 1,
    closed_loop: { following: "leader-braking-v1", leader_headway_s: 1, ...(synchronous ? { external_flow: true, boundary_exchange: "synchronous-v1" } : {}), ...closed_loop } });
}

// Writes map.json, arrivals.json and manifest.json (the layout of port/native-backend.mjs writePackage; the freeway scenario has no sidecars).
// No JS engine reset runs, so a 500 km road costs nothing here: the C++ loader is the judge.
export function writeLongPackage(scenario, directory) {
  mkdirSync(directory, { recursive: true });
  const manifest = { ...scenario.manifest, map: "map.json", closed_loop: { ...scenario.manifest.closed_loop, demand: "arrivals.json" } };
  writeFileSync(join(directory, "map.json"), `${JSON.stringify(scenario.map)}\n`);
  writeFileSync(join(directory, "arrivals.json"), `${JSON.stringify(scenario.arrivals ?? [])}\n`);
  writeFileSync(join(directory, "manifest.json"), `${JSON.stringify(manifest)}\n`);
}

// The v0.4 region-cost population: one car per 1000/density m per lane, front-most first one tick apart (the core admits one car per
// lane per tick), then a feed that keeps the density at the entry speed. Same numbers as research/v04/region-cost.mjs costArrivals.
export async function fullLoadArrivals(laneIds, length_m, horizon_s, options = {}) {
  const { costArrivals } = await import("../v04/region-cost.mjs");
  return costArrivals(laneIds, length_m, horizon_s, options);
}

// A starting window only: cars between `from_m` and `to_m` at the probe density, front-most first, one per lane per tick, no feed.
export function windowArrivals(laneIds, from_m, to_m, { density = DENSITY_PER_KM_LANE, entry_mps = ENTRY_MPS, desired_mps = 100 / 3.6 } = {}) {
  const spacing = 1000 / density;
  const perLane = Math.floor((to_m - from_m) / spacing) + 1;
  const arrivals = [];
  for (const lane of laneIds) {
    for (let i = 0; i < perLane; i += 1) {
      arrivals.push({ id: `${lane}#w${i}`, tick: 1 + i, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps, entry_speed_mps: entry_mps,
        entry_front_s_m: from_m + (perLane - 1 - i) * spacing });
    }
  }
  return { arrivals, per_lane: perLane, initial: perLane * laneIds.length };
}

const byTick = arrivals => {
  const map = new Map();
  for (const row of arrivals) {
    const key = row.tick;
    if (!map.has(key)) map.set(key, []);
    map.get(key).push({ entry_front_s_m: 5, ...row });
  }
  return map;
};

const percentile = (sorted, p) => (sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null);

// Loads a package on the synchronous boundary and steps it `ticks` times in lock step.
//   output "discard": frames are read and counted, not parsed (every `parse_every`-th frame is parsed for the agent count);
//   output "parse": every frame is parsed (JSON.parse of the line) and the parse time recorded.
// Returns { loaded, load_s, rss_mib (this process, peak), rss_child_hwm_mib, rss_child_at_load_mib, wall_per_sim_s, frame_bytes_per_tick,
//   error, frames, samples, aborted, exit }. `error` is the loader's own stderr text when the package is rejected.
export async function probeLongRun({ length_m, lanes = 3, density_per_km_lane = DENSITY_PER_KM_LANE, ticks = 0, output = "discard", closed_loop = {},
  arrivals = null, population = "full", sample_ticks = [], sample_every = 0, parse_every = 0, cli = process.env.JUNCTION_CORE_CLI, keep_dir = null,
  rss_abort_mib = RSS_ABORT_MIB, scenario = null, on_frame = null, frame_ticks = [] } = {}) {
  if (!cli) throw new Error("probeLongRun needs JUNCTION_CORE_CLI");
  const laneIds = laneIdsOf(lanes);
  let rows = arrivals;
  if (!rows && population === "full" && ticks > 0) rows = (await fullLoadArrivals(laneIds, length_m, ticks / STEP_HZ, { density: density_per_km_lane })).arrivals;
  rows ??= [];
  const root = keep_dir ? null : mkdtempSync(join(tmpdir(), "v05-long-"));
  const dir = keep_dir ? resolve(keep_dir) : join(root, "pkg");
  const result = { loaded: false, load_s: null, rss_mib: null, rss_child_hwm_mib: null, rss_child_at_load_mib: null, wall_per_sim_s: null,
    frame_bytes_per_tick: null, error: null, frames: 0, samples: [], aborted: null, exit: null };
  let driver = null;
  try {
    writeLongPackage(scenario ?? await longScenario({ length_m, lanes, duration_ticks: ticks + 50, closed_loop }), dir);
    driver = new CoreDriver(cli, dir);
    const scene = await driver.readLine();
    if (!scene) {
      result.error = driver.stderr || "the core closed its output without a scene record";
      result.exit = driver.exit;
      return result;
    }
    result.loaded = true;
    result.load_s = round(driver.seconds_since_spawn(), 4);
    result.rss_child_at_load_mib = round((driver.hwm_kib() ?? 0) / KIB_PER_MIB, 1);
    const schedule = byTick(rows);
    const parseMs = [];
    const agentCounts = [];
    let bytes = 0;
    const sampleSet = new Set(sample_ticks);
    const frameAll = frame_ticks === "all";
    const frameSet = new Set(Array.isArray(frame_ticks) ? frame_ticks : []);
    const started = process.hrtime.bigint();
    const cpuOf = () => { try { const f = readFileSync(`/proc/${driver.pid}/stat`, "utf8").split(") ")[1].split(" "); return (Number(f[11]) + Number(f[12])) / 100; } catch { return null; } };
    const sample = tick => {
      const entry = { tick, sim_s: tick / STEP_HZ, wall_s: round(Number(process.hrtime.bigint() - started) / 1e9, 2), child_cpu_s: cpuOf(),
        child_hwm_mib: round((driver.hwm_kib() ?? 0) / KIB_PER_MIB, 1), child_rss_mib: round((driver.rss_kib() ?? 0) / KIB_PER_MIB, 1),
        node_rss_mib: round(process.memoryUsage().rss / 2 ** 20, 1) };
      result.samples.push(entry);
      return entry;
    };
    for (let tick = 1; tick <= ticks; tick += 1) {
      const input = { target_tick: tick };
      const due = schedule.get(tick);
      if (due) input.arrivals = due;
      const answer = await driver.step(input);
      if (!answer.line) { result.error = driver.stderr || "the core stopped"; result.exit = driver.exit; break; }
      result.frames += 1;
      bytes += answer.bytes;
      if (output === "parse" || (parse_every && tick % parse_every === 0) || frameAll || frameSet.has(tick)) {
        const t0 = performance.now();
        const frame = JSON.parse(answer.line.toString("utf8"));
        if (on_frame && (frameAll || frameSet.has(tick))) on_frame(tick, frame);
        if (output === "parse") parseMs.push(performance.now() - t0);
        agentCounts.push({ tick, bytes: answer.bytes, agents: frame.observation?.agents?.length ?? 0 });
      }
      if (sampleSet.has(tick) || (sample_every && tick % sample_every === 0)) {
        const entry = sample(tick);
        if (entry.child_rss_mib > rss_abort_mib || entry.node_rss_mib > rss_abort_mib) {
          result.aborted = `RSS above ${rss_abort_mib} MiB at tick ${tick}`;
          break;
        }
      }
    }
    const wall_s = Number(process.hrtime.bigint() - started) / 1e9;
    if (result.frames) {
      result.wall_s = round(wall_s, 3);
      result.wall_per_sim_s = round(wall_s / (result.frames / STEP_HZ), 5);
      result.frame_bytes_per_tick = round(bytes / result.frames, 1);
      result.child_cpu_s = cpuOf();
      result.child_cpu_per_sim_s = result.child_cpu_s === null ? null : round(result.child_cpu_s / (result.frames / STEP_HZ), 5);
    }
    result.rss_child_hwm_mib = round((driver.hwm_kib() ?? 0) / KIB_PER_MIB, 1);
    result.rss_mib = round(process.resourceUsage().maxRSS / KIB_PER_MIB, 1);
    if (parseMs.length) {
      const sorted = [...parseMs].sort((a, b) => a - b);
      result.parse_ms = { n: sorted.length, mean: round(sorted.reduce((a, b) => a + b, 0) / sorted.length, 4), p50: round(percentile(sorted, 0.5), 4), p95: round(percentile(sorted, 0.95), 4), max: round(sorted.at(-1), 4) };
    }
    if (agentCounts.length) result.agent_counts = agentCounts;
    return result;
  } catch (error) {
    result.error ??= error.message;
    return result;
  } finally {
    if (driver) { driver.kill(); await driver.close(); }
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

// ---- Q1: the region-cost method (package arrivals, stdout to /dev/null), plus the child's peak RSS --------------------------------

function childOf(parentPid) {
  try { return Number(readFileSync(`/proc/${parentPid}/task/${parentPid}/children`, "utf8").trim().split(" ")[0]) || null; } catch { return null; }
}

// One batch run: wall seconds of the whole process, the child's CPU seconds (user + system) and its peak RSS (GNU time %M, KiB).
export async function costRun({ length_m, lanes = 3, horizon_s, cli = process.env.JUNCTION_CORE_CLI, rss_abort_mib = RSS_ABORT_MIB }) {
  if (!cli) throw new Error("costRun needs JUNCTION_CORE_CLI");
  const laneIds = laneIdsOf(lanes);
  const { arrivals, initial, fill_s } = await fullLoadArrivals(laneIds, length_m, horizon_s);
  const scenario = await longScenario({ length_m, lanes, duration_ticks: horizon_s * STEP_HZ, arrivals, synchronous: false });
  const root = mkdtempSync(join(tmpdir(), "v05-cost-"));
  const dir = join(root, "pkg");
  try {
    writeLongPackage(scenario, dir);
    const sink = openSync("/dev/null", "w");
    const report = join(root, "time.txt");
    const start = process.hrtime.bigint();
    const child = spawn("/usr/bin/time", ["-f", "%U %S %M", "-o", report, cli, dir], { stdio: ["ignore", sink, "pipe"] });
    let stderr = "", aborted = null, peak_kib = 0;
    child.stderr.on("data", chunk => { if (stderr.length < 2000) stderr += chunk; });
    const watchdog = setInterval(() => {
      const pid = childOf(child.pid);
      const rss = pid ? procKiB(pid, "VmRSS") : null;
      if (rss) peak_kib = Math.max(peak_kib, rss);
      if (rss && rss / KIB_PER_MIB > rss_abort_mib) { aborted = `RSS above ${rss_abort_mib} MiB`; if (pid) process.kill(pid, "SIGKILL"); }
    }, 500);
    const code = await new Promise((done, fail) => { child.on("error", fail); child.on("close", done); });
    clearInterval(watchdog);
    closeSync(sink);
    const wall_s = Number(process.hrtime.bigint() - start) / 1e9;
    let user_s = NaN, system_s = NaN, max_kib = NaN;
    try { [user_s, system_s, max_kib] = readFileSync(report, "utf8").trim().split("\n").at(-1).split(" ").map(Number); } catch { /* no report */ }
    return { length_m, lanes, horizon_s, vehicles: arrivals.length, initial_vehicles: initial, fill_s, exit_code: code, error: code === 0 ? null : stderr.trim(), aborted,
      wall_s: round(wall_s, 3), cpu_s: round(user_s + system_s, 3), rss_child_hwm_mib: round(max_kib / KIB_PER_MIB, 1), rss_polled_peak_mib: round(peak_kib / KIB_PER_MIB, 1) };
  } finally { rmSync(root, { recursive: true, force: true }); }
}

// Marginal cost per simulated second from two horizons (the region-cost fit, on CPU seconds), and the 4,000 s trip it implies.
export function fitCost(points) {
  const [a, b] = [...points].sort((x, y) => x.horizon_s - y.horizon_s);
  const per = (b.cpu_s - a.cpu_s) / (b.horizon_s - a.horizon_s);
  return { cpu_per_sim_s: round(per, 5), extrapolated_s_for: (sim_s) => round(b.cpu_s + per * (sim_s - b.horizon_s), 1) };
}

// ---- Q2: arrivals on a synchronous boundary, mid-run ----------------------------------------------------------------------------

const arrival = (id, lane, front, speed = 0, extra = {}) => ({ id, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps: 25, entry_speed_mps: speed, entry_front_s_m: front, length_m: 5, ...extra });

// Each case runs in its own core process (a fatal input ends the process). `script` maps a line number (tick) to the arrivals sent on it.
// The first arrival goes in at line 10, so every later arrival is mid-run. The case reports, per requested id: the status the boundary gave
// when it was requested, the frame tick it was first seen as an agent, its first s_m, and the core's error text when the process stopped.
export const ENTRY_CASES = {
  baseline_free_position: { 10: [arrival("A", "through-0", 500)] },
  same_line_same_position: { 10: [arrival("A", "through-0", 500), arrival("B", "through-0", 500)] },
  same_line_distinct_positions: { 10: [arrival("A", "through-0", 500), arrival("B", "through-0", 400)] },
  later_tick_same_position_front_car_slow: { 10: [arrival("A", "through-0", 500)], 14: [arrival("B", "through-0", 500)] },
  later_tick_partial_overlap: { 10: [arrival("A", "through-0", 500)], 14: [arrival("B", "through-0", 498)] },
  later_tick_free_gap_behind_5m_fast_entry: { 10: [arrival("A", "through-0", 500)], 14: [arrival("B", "through-0", 490, 25)] },
  later_tick_other_lane_same_position: { 10: [arrival("A", "through-0", 500)], 14: [arrival("B", "through-1", 500)] },
  duplicate_id_after_entry: { 10: [arrival("A", "through-0", 500)], 14: [arrival("A", "through-1", 500)] },
  same_line_distinct_positions_entry_speed_25: { 10: [arrival("A", "through-0", 500, 25), arrival("B", "through-0", 400, 25)] },
  free_arrival_entry_speed_25: { 10: [arrival("A", "through-0", 500, 25)] },
  queued_arrival_entry_speed_25: { 10: [arrival("A", "through-0", 500), arrival("B", "through-0", 500, 25)] },
  reference_default_length: { 10: [{ ...arrival("A", "through-0", 500), length_m: undefined }] },
  reference_length_8: { 10: [arrival("A", "through-0", 500, 0, { length_m: 8 })] },
  reference_length_12: { 10: [arrival("A", "through-0", 500, 0, { length_m: 12 })] },
};

export async function probeEntryCase(name, script, { length_m = 2000, ticks = 80, cli = process.env.JUNCTION_CORE_CLI } = {}) {
  const root = mkdtempSync(join(tmpdir(), "v05-entry-"));
  const dir = join(root, "pkg");
  const out = { case: name, requested: {}, first_seen: {}, error: null, stopped_at_line: null, exit: null, final_pending: null };
  let driver = null;
  try {
    writeLongPackage(await longScenario({ length_m, duration_ticks: ticks + 50 }), dir);
    driver = new CoreDriver(cli, dir);
    if (!(await driver.readLine())) { out.error = driver.stderr; return out; }
    for (let line = 1; line <= ticks; line += 1) {
      const input = { target_tick: line };
      if (script[line]) input.arrivals = script[line].map(row => ({ tick: line, ...row }));
      const answer = await driver.step(input);
      if (!answer.line) { out.error = driver.stderr || "the core stopped"; out.stopped_at_line = line; out.exit = driver.exit; return out; }
      const frame = JSON.parse(answer.line.toString("utf8"));
      for (const row of frame.boundary?.requested ?? []) out.requested[row.id] = { line, frame_tick: frame.observation.tick, status: row.status };
      for (const agent of frame.observation.agents) {
        if (out.first_seen[agent.id]) continue;
        out.first_seen[agent.id] = { frame_tick: frame.observation.tick, line, lane_id: agent.lane_id, s_m: agent.s_m, position_x_m: agent.position_m[0], length_m: agent.length_m, velocity_mps: agent.velocity_mps[0] };
      }
      out.final_pending = frame.observation.pending;
    }
    return out;
  } catch (error) { out.error ??= error.message; return out; }
  finally { if (driver) { driver.kill(); await driver.close(); } rmSync(root, { recursive: true, force: true }); }
}

// ---- Q3, Q4, Q5 ---------------------------------------------------------------------------------------------------------------

// Q3: the package loads (or not), how long it takes, the child's memory, and the error of the station the core reports against the station
// the arrival asked for. Reference point: s_m is the car's centre (Q2 b), so the expected s_m of a car whose front is at F is F - length/2.
export async function probeLoad({ length_m, lanes = 3 }) {
  const length = 5;
  const probes = [
    { id: "near-start", lane: "through-0", front: 5 }, { id: "mid", lane: "through-1", front: length_m / 2 + 0.123456789 },
    { id: "near-end", lane: "through-2", front: length_m - 10 } ];
  // Three moving cars (entry speed 25 m/s asked, no leader ahead, one tick after the static cars so the lane takes them on the tick asked) far apart
  // on their own lane: the distance each covers in 100 ticks must not depend on where on the map it is, whatever the map length.
  const drives = [
    { id: "drive-start", lane: "through-0", front: 200 }, { id: "drive-mid", lane: "through-1", front: length_m / 2 + 1000 },
    { id: "drive-end", lane: "through-2", front: length_m - 600 } ];
  const arrivals = [...probes.map(p => ({ ...arrival(p.id, p.lane, p.front, 0, { length_m: length }), tick: 2 })),
    ...drives.map(p => ({ ...arrival(p.id, p.lane, p.front, 25, { length_m: length }), tick: 3 }))];
  const first = new Map(), later = new Map();
  const run = await probeLongRun({ length_m, lanes, ticks: 115, arrivals, population: "none", sample_ticks: [115], output: "discard", frame_ticks: [3, 4, 102, 103, 104, 105],
    on_frame: (tick, frame) => { for (const agent of frame.observation.agents) {
      if (!first.has(agent.id)) first.set(agent.id, { tick: frame.observation.tick, agent });
      if (frame.observation.tick === first.get(agent.id).tick + 100) later.set(agent.id, agent);
    } } });
  const stations = probes.map(p => {
    const found = first.get(p.id);
    const expected = p.front - length / 2;
    return { id: p.id, lane_id: p.lane, entry_front_s_m: p.front, first_frame_tick: found?.tick ?? null, expected_s_m: expected, s_m: found?.agent.s_m ?? null,
      error_m: found ? found.agent.s_m - expected : null, position_x_m: found?.agent.position_m[0] ?? null, x_error_m: found ? found.agent.position_m[0] - expected : null };
  });
  const travelled = drives.map(p => {
    const a = first.get(p.id), b = later.get(p.id);
    return { id: p.id, entry_front_s_m: p.front, s_first_m: a?.agent.s_m ?? null, s_after_100_ticks_m: b?.s_m ?? null, distance_m: a && b ? b.s_m - a.agent.s_m : null };
  });
  const distances = travelled.map(t => t.distance_m);
  const spread = distances.every(d => d !== null) ? Math.max(...distances) - Math.min(...distances) : null;
  return { length_m, lanes, ...run, stations, travelled, distance_spread_m: spread,
    max_abs_station_error_m: stations.every(s => s.error_m !== null) ? Math.max(...stations.map(s => Math.abs(s.error_m))) : null };
}

// Q3 (continued): one car drives the whole 500 km at its 25 m/s entry speed, alone. Its centre must stay on 2.5 + 25 t (front 5 m at the
// start) to float64 noise, and it must leave at the road end when its front reaches it. Reported every 10,000 ticks and at the exit.
export async function probeTrip({ length_m, lanes = 3 }) {
  const length = 5, spawn = 2;
  const car = { ...arrival("ego", "through-0", 5, 25, { length_m: length }), tick: spawn };
  const exit_s = (length_m - length / 2 - 2.5) / 25;
  const ticks = Math.ceil(exit_s * STEP_HZ) + spawn + 60;
  const checks = [];
  let lastSeen = null, firstGone = null, spawnTick = null;
  const run = await probeLongRun({ length_m, lanes, ticks, arrivals: [car], population: "none", output: "parse", frame_ticks: "all",
    on_frame: (tick, frame) => {
      const agent = frame.observation.agents[0];
      const obs = frame.observation.tick;
      if (agent) {
        spawnTick ??= obs;
        lastSeen = { tick: obs, s_m: agent.s_m };
        if ((obs - spawnTick) % 10000 === 0) checks.push({ tick: obs, s_m: agent.s_m, expected_s_m: 2.5 + 25 * (obs - spawnTick) / STEP_HZ, error_m: agent.s_m - (2.5 + 25 * (obs - spawnTick) / STEP_HZ) });
      } else if (lastSeen && firstGone === null) firstGone = obs;
    } });
  return { length_m, lanes, ...run, agent_counts: undefined, spawn_tick: spawnTick, expected_exit_tick_after_spawn: Math.round(exit_s * STEP_HZ), last_seen: lastSeen,
    first_frame_without_car: firstGone, max_abs_error_m: checks.length ? Math.max(...checks.map(c => Math.abs(c.error_m))) : null, checks };
}

// Q4: a ~100-car window (3 lanes, 28 veh/km/lane over 1,300 m: the plan's 300 m behind and 1,000 m ahead) in the middle of the road,
// all frames parsed. Bytes per frame against the agent count give the per-car bytes; parse time is JSON.parse of the frame line.
export async function probeWindow({ length_m, lanes = 3, ticks = 300 }) {
  const from = Math.max(0, length_m / 2 - 300);
  const { arrivals, initial } = windowArrivals(laneIdsOf(lanes), from, from + 1300);
  const run = await probeLongRun({ length_m, lanes, ticks, arrivals, output: "parse", population: "none" });
  const points = run.agent_counts ?? [];
  const steady = points.filter(p => p.agents >= initial);
  let slope = null, intercept = null;
  if (points.length > 2) {
    const n = points.length, mx = points.reduce((a, p) => a + p.agents, 0) / n, my = points.reduce((a, p) => a + p.bytes, 0) / n;
    const sxx = points.reduce((a, p) => a + (p.agents - mx) ** 2, 0);
    if (sxx > 0) { slope = points.reduce((a, p) => a + (p.agents - mx) * (p.bytes - my), 0) / sxx; intercept = my - slope * mx; }
  }
  return { length_m, lanes, window: { from_m: from, to_m: from + 1300, initial_cars: initial }, ...run, agent_counts: undefined,
    steady_frames: steady.length, steady_mean_agents: steady.length ? round(steady.reduce((a, p) => a + p.agents, 0) / steady.length, 1) : null,
    steady_mean_bytes: steady.length ? round(steady.reduce((a, p) => a + p.bytes, 0) / steady.length, 0) : null,
    bytes_per_agent: slope === null ? null : round(slope, 1), bytes_fixed: intercept === null ? null : round(intercept, 0) };
}

// Q5: the core's own RSS over simulated time: full load, natural exits at the road end, lock-step frames read and discarded. VmHWM is
// sampled at 1,000, 2,000 and 4,000 simulated seconds (and every 250 s), from one run of the longest length (the core is deterministic,
// so the 1,000 s and 2,000 s readings are what separate runs of those lengths would report).
export async function probeRss({ length_m, lanes = 3, ticks }) {
  const sample_ticks = [10000, 20000, 40000].filter(t => t <= ticks);
  return { length_m, lanes, ticks, ...(await probeLongRun({ length_m, lanes, ticks, output: "discard", parse_every: 500, sample_ticks, sample_every: 2500 })) };
}

// ---- command line -------------------------------------------------------------------------------------------------------------

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { case: { type: "string" }, length_m: { type: "string" }, horizon_s: { type: "string" }, ticks: { type: "string" },
    lanes: { type: "string", default: "3" }, name: { type: "string" } } });
  const lanes = Number(values.lanes);
  const length_m = Number(values.length_m);
  let record;
  if (values.case === "cost") record = await costRun({ length_m, lanes, horizon_s: Number(values.horizon_s) });
  else if (values.case === "entry") {
    const names = values.name ? [values.name] : Object.keys(ENTRY_CASES);
    record = [];
    for (const name of names) record.push(await probeEntryCase(name, ENTRY_CASES[name]));
  } else if (values.case === "load") record = await probeLoad({ length_m, lanes });
  else if (values.case === "trip") record = await probeTrip({ length_m, lanes });
  else if (values.case === "window") record = await probeWindow({ length_m, lanes, ticks: Number(values.ticks ?? 300) });
  else if (values.case === "rss") record = await probeRss({ length_m, lanes, ticks: Number(values.ticks) });
  else throw new Error(`unknown --case ${values.case}`);
  console.log(JSON.stringify(record));
}

