// v0.4 Task 8: cost of a freeway region on the C++ core. Builds a straight freeway corridor (F0 template, lanes of the given
// count, one carriageway), fills it with cars at a fixed density, runs junction_core_cli on one core with the replay stream sent
// to /dev/null (the serialisation cost is part of the cost), and reports wall time per simulated second. The limit rule
// (decision D4) is the largest measured side whose extrapolated 20-minute run finishes within the target.
//   node research/v04/region-cost.mjs --sweep 5000,10000 --lanes 6 --out research/v04/region-cost.json
//   node research/v04/region-cost.mjs --length 2000 [--horizons H1,H2] [--lanes 3] [--keep DIR]   (JUNCTION_CORE_CLI must be set)
// Every number is a fixture or a target, not a model value (plan constants register):
//   28 veh/km/lane   spec §10 (critical density, second-hand) .............. [cited, second-hand]
//   100 km/h design speed, 25 m/s entry speed ............................. [assumption] (probe fixture, as research/v04/probe-set.mjs)
//   120 s target for a 20-minute (1,200 s) run ............................ [assumption] (decision D4, interactive latency)
import { spawn } from "node:child_process";
import { closeSync, mkdtempSync, openSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { parseArgs } from "node:util";
import { fileURLToPath } from "node:url";

export const DENSITY_PER_KM_LANE = 28;
export const ENTRY_MPS = 25;
export const RUN_S = 1200;
export const TARGET_S = 120;
export const DEFAULT_LIMIT_M = 3000;
const STEP_HZ = 10;

// A starting population (one car per 1000/28 m per lane, the first front at 5 m) and, after it, a feed that keeps the same density
// at the entry speed: one car per lane every 1/(density x speed) seconds. The core admits one car per lane per tick, so the
// population is asked for one tick apart, front-most first, and is complete after `fill_s` seconds (population ticks / 10).
// Returns the arrivals, the population count and fill_s.
export function costArrivals(laneIds, length_m, horizon_s, { density = DENSITY_PER_KM_LANE, entry_mps = ENTRY_MPS, desired_mps = 100 / 3.6 } = {}) {
  const spacing = 1000 / density;
  const perLane = Math.floor((length_m - 5) / spacing) + 1;
  const feedTicks = Math.round(STEP_HZ / (density / 1000 * entry_mps));
  const arrivals = [];
  for (const lane of laneIds) {
    for (let i = 0; i < perLane; i += 1) {
      arrivals.push({ id: `${lane}#p${i}`, tick: 1 + i, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps, entry_speed_mps: entry_mps,
        entry_front_s_m: 5 + (perLane - 1 - i) * spacing });
    }
    for (let tick = perLane + feedTicks, n = 0; tick <= horizon_s * STEP_HZ; tick += feedTicks, n += 1) {
      arrivals.push({ id: `${lane}#f${n}`, tick, type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps, entry_speed_mps: entry_mps });
    }
  }
  return { arrivals, initial: perLane * laneIds.length, fill_s: perLane / STEP_HZ };
}

export async function costScenario({ length_m, lanes = 3, horizon_s }) {
  const { buildFreewayTemplate, freewayScenario } = await import("../freeway-template.mjs");
  const mainline = { design_speed_kph: 100, lanes, length_m, road_kind: "freeway", setting: "rural", speed_limit_mps: 100 / 3.6 };
  const template = buildFreewayTemplate({ mainline, elements: [], vehicle_types: ["car"] });
  const { arrivals, initial, fill_s } = costArrivals(template.map.lanes.map(lane => lane.id), length_m, horizon_s);
  const scenario = freewayScenario(template, { arrivals, duration_ticks: horizon_s * STEP_HZ, seed: 1,
    closed_loop: { following: "leader-braking-v1", leader_headway_s: 1 } });
  return { scenario, vehicles: arrivals.length, initial, fill_s };
}

// Wall seconds of the whole process (the loader included) and the child's own CPU seconds (user + system, from GNU time). On a
// core the run has to itself the two agree; when another process shares the core the wall time grows and the CPU time does not, so
// the limit is fitted on CPU time.
export function runTimed(dir, cli) {
  return new Promise((done, fail) => {
    const sink = openSync("/dev/null", "w");
    const report = join(mkdtempSync(join(tmpdir(), "v04-time-")), "time.txt");
    const start = process.hrtime.bigint();
    const child = spawn("/usr/bin/time", ["-f", "%U %S", "-o", report, cli, dir], { stdio: ["ignore", sink, "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { if (stderr.length < 2000) stderr += chunk; });
    child.on("error", fail);
    child.on("close", code => {
      closeSync(sink);
      const wall_s = Number(process.hrtime.bigint() - start) / 1e9;
      let cpu_s = NaN;
      try { cpu_s = readFileSync(report, "utf8").trim().split("\n").at(-1).split(" ").reduce((sum, v) => sum + Number(v), 0); } catch { /* no report */ }
      rmSync(dirname(report), { recursive: true, force: true });
      done({ code, stderr: stderr.trim(), wall_s, cpu_s });
    });
  });
}

// Two runs of different horizon give the marginal cost per simulated second; the 20-minute time is the longer run's own time
// plus that slope for the remaining seconds. The slope is measured after the starting population is complete and uses a population
// that a longer run can only thin (cars leave, the entry is throttled), so it is an upper bound for a full run.
export function fitCost(points) {
  const [a, b] = [...points].sort((x, y) => x.horizon_s - y.horizon_s);
  const per = (b.wall_s - a.wall_s) / (b.horizon_s - a.horizon_s);
  return { wall_per_sim_s: per, extrapolated_20min_s: b.wall_s + per * (RUN_S - b.horizon_s) };
}

// Largest measured side whose extrapolated time is within the target; never below the ordinary limit.
export function limitFrom(rows, { target_s = TARGET_S, floor_m = DEFAULT_LIMIT_M } = {}) {
  return Math.max(floor_m, ...rows.filter(row => row.extrapolated_20min_s <= target_s).map(row => row.side_m));
}

async function once({ length_m, lanes, horizon_s, cli, keep }) {
  const { writeProbePackage } = await import("./probe.mjs");
  const { scenario, vehicles, initial, fill_s } = await costScenario({ length_m, lanes, horizon_s });
  const root = keep ? null : mkdtempSync(join(tmpdir(), "v04-cost-"));
  const dir = keep ? resolve(keep) : join(root, "pkg");
  try {
    await writeProbePackage(scenario, dir);
    const run = await runTimed(dir, cli);
    if (run.code !== 0) throw new Error(`junction_core_cli exit ${run.code}: ${run.stderr}`);
    return { horizon_s, wall_s: run.wall_s, cpu_s: run.cpu_s, vehicles, initial, fill_s };
  } finally { if (root) rmSync(root, { recursive: true, force: true }); }
}

export async function measure({ length_m, lanes = 3, horizons, cli = process.env.JUNCTION_CORE_CLI, keep }) {
  if (!cli) throw new Error("region-cost needs JUNCTION_CORE_CLI");
  // Default windows: the population is complete at fill_s; measure 10 s and 30 s after that, so the slope is the cost of a full road.
  const { fill_s } = costArrivals(Array.from({ length: lanes }, (_, i) => `l${i}`), length_m, 0);
  horizons ??= [Math.ceil(fill_s) + 10, Math.ceil(fill_s) + 30];
  const points = [];
  for (const horizon_s of horizons) points.push(await once({ length_m, lanes, horizon_s, cli, keep }));
  const fit = fitCost(points.map(p => ({ horizon_s: p.horizon_s, wall_s: p.cpu_s })));
  const round = (v, d) => +v.toFixed(d);
  return { side_m: length_m, lanes, initial_vehicles: points[0].initial, fill_s: points[0].fill_s, horizons_s: horizons, wall_s: points.map(p => round(p.wall_s, 3)), cpu_s: points.map(p => round(p.cpu_s, 3)),
    wall_per_sim_s: round(fit.wall_per_sim_s, 5), extrapolated_20min_s: round(fit.extrapolated_20min_s, 1) };
}

// Runs the sides one after the other (never in parallel) and returns the record that research/v04/region-cost.json keeps.
export async function sweep(sides, { lanes = 6, ...options } = {}) {
  const rows = [];
  for (const side of sides) rows.push(await measure({ length_m: side, lanes, ...options }));
  return { schema: "v04-region-cost-v1", target_s: TARGET_S, run_s: RUN_S, density_per_km_lane: DENSITY_PER_KM_LANE, entry_mps: ENTRY_MPS,
    lanes, floor_m: DEFAULT_LIMIT_M, limit_m: limitFrom(rows), rows };
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { values } = parseArgs({ options: { length: { type: "string" }, horizons: { type: "string" }, lanes: { type: "string", default: "3" },
    keep: { type: "string" }, sweep: { type: "string" }, out: { type: "string" } } });
  const horizons = values.horizons?.split(",").map(Number);
  if (values.sweep) {
    const record = await sweep(values.sweep.split(",").map(Number), { lanes: Number(values.lanes), horizons });
    if (values.out) writeFileSync(values.out, `${JSON.stringify(record, null, 2)}\n`);
    console.log(JSON.stringify(record));
  } else console.log(JSON.stringify(await measure({ length_m: Number(values.length), lanes: Number(values.lanes), horizons, keep: values.keep })));
}
