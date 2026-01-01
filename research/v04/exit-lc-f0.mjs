// v0.4 T15: the F0 reproducer of docs/superpowers/research/2026-12-08-v04-exit-lane-change.md section 2 as a tracked module: a 3-lane freeway, mainline
// 2,600 m, one exit x1 at 1,500 m (acceleration_lane dead-end, ramp 60 km/h, 150 m), car only. Background traffic per lane at a stated flow (Poisson
// headways, desired and entry speed 27.78 m/s) plus `per_lane` exit cars per lane (lanes 2, 1, 0 in turn, one every `gap_s` from t = 90 s) with the
// missed-exit continuation = own lane, inside a closed_loop.freeway block. The numbers are the investigation's; none is tuned here.
//
//   buildF0({ flow, seed, variant, per_lane, gap_s }) -> scenario
//   runF0({ flow, seed, variant, cli, per_lane, gap_s }) -> { completed: {through-2, through-1, through-0}, exit_cars, contacts, touches, ... }
//   node research/v04/exit-lc-f0.mjs --out rows.json [--flows 1200,600] [--seeds 1,2,3] [--variants off,room,gap,window,all]
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { buildFreewayTemplate, freewayScenario } from "../freeway-template.mjs";
import { writeFreewayPackage } from "../freeway-package.mjs";
import { EXIT_LC_VARIANTS, exitLcConfig } from "./exit-lc.mjs";

const V = 100 / 3.6;
const MAIN = { design_speed_kph: 100, lanes: 3, length_m: 2600, road_kind: "freeway", setting: "rural", speed_limit_mps: V };
const RAMP = { ramp_design_speed_kph: 60, ramp_speed_limit_mps: 60 / 3.6, ramp_length_m: 150 };
const EXIT = { kind: "exit_parallel", id: "x1", side: "right", at_m: 1500, ...RAMP };
const DT = 0.1;
const LANES = ["through-2", "through-1", "through-0"];

const rngFor = seed => {
  let a = (seed * 2654435761) >>> 0;
  return () => { a |= 0; a = (a + 0x6D2B79F5) | 0; let t = Math.imul(a ^ (a >>> 15), 1 | a); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
};

export function buildF0({ flow = 1200, seed = 1, variant = "off", per_lane = 24, gap_s = 6, mode = "poisson" } = {}) {
  const { rules, freeway } = exitLcConfig(variant);
  const template = buildFreewayTemplate({ mainline: MAIN, elements: [EXIT], vehicle_types: ["car"] }, { acceleration_lane: "dead-end", ...rules });
  const rng = rngFor(seed);
  const arrivals = [];
  const mean = 3600 / flow;
  const endS = 90 + gap_s * per_lane * 3 + 30;
  for (const lane of ["through-0", "through-1", "through-2"]) {
    let t = rng() * mean;
    let k = 0;
    while (t < endS) {
      arrivals.push({ id: `b${lane.slice(-1)}-${k++}`, tick: Math.max(1, Math.round(t / DT)), type: "car", start_lane_id: lane, end_lane_id: lane, desired_mps: V, entry_speed_mps: V });
      t += mode === "poisson" ? -Math.log(1 - rng()) * mean : mean;
    }
  }
  let tx = 90;
  const counter = { "through-2": 0, "through-1": 0, "through-0": 0 };
  for (let i = 0; i < per_lane * 3; i += 1) {
    const lane = LANES[i % 3];
    arrivals.push({ id: `x${lane.slice(-1)}-${counter[lane]++}`, tick: Math.round(tx / DT), type: "car", start_lane_id: lane, end_lane_id: "ramp-x1", desired_mps: V, entry_speed_mps: V });
    tx += gap_s;
  }
  arrivals.sort((a, b) => a.tick - b.tick || (a.id < b.id ? -1 : 1));
  const duration_ticks = Math.round((90 + gap_s * per_lane * 3 + 120) / DT);
  const scenario = freewayScenario(template, { arrivals, duration_ticks, seed, closed_loop: { following: "leader-braking-v1", leader_headway_s: 1, freeway } });
  // freewayScenario sets the continuation only for a car with no route; the lane-0 car has one, so give every exit car its own lane as the continuation.
  for (const row of scenario.arrivals) if (row.id.startsWith("x") && row.missed_exit_end_lane_id === undefined) row.missed_exit_end_lane_id = row.start_lane_id;
  return scenario;
}

export async function runF0({ cli = process.env.JUNCTION_CORE_CLI, ...options } = {}) {
  if (!cli) throw new Error("runF0 needs a cli option or JUNCTION_CORE_CLI");
  const scenario = buildF0(options);
  const root = mkdtempSync(join(tmpdir(), "v04-f0-"));
  try {
    const dir = join(root, "pkg");
    await writeFreewayPackage(scenario, dir, { cli });
    const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
    let stderr = "";
    child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += chunk; });
    const closed = new Promise(done => child.on("close", code => done(code)));
    const missed = new Set(), despawned = new Set(), starts = [];
    let contacts = 0, touches = 0, end_reason = null, frames = 0;
    for await (const text of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!text) continue;
      const row = JSON.parse(text);
      if (row.type !== "frame") continue;
      frames += 1;
      for (const e of row.events) {
        if (e.type === "missed_exit") missed.add(e.agent_id);
        else if (e.type === "despawn") despawned.add(e.agent_id);
        else if (e.type === "contact") contacts += 1;
        else if (e.type === "tolerated_touch") touches += 1;
        else if (e.type === "lane_change_start" && e.agent_id.startsWith("x")) starts.push({ id: e.agent_id, zone: e.zone_id, tick: row.observation.tick });
      }
      if (row.done) end_reason = row.end_reason;
    }
    const exit_code = await closed;
    const exits = scenario.arrivals.filter(a => a.id.startsWith("x"));
    const completed = {}, per = {};
    for (const lane of LANES) {
      const cars = exits.filter(a => a.start_lane_id === lane);
      per[lane] = cars.length;
      completed[lane] = cars.filter(a => !missed.has(a.id)).length;
    }
    const unfinished = exits.filter(a => !missed.has(a.id) && !despawned.has(a.id)).length;
    return { flow: options.flow ?? 1200, seed: options.seed ?? 1, variant: options.variant ?? "off", exit_code, stderr: stderr.trim(), end_reason, frames,
      exit_cars: per, completed, unfinished, contacts, touches, spawned: scenario.arrivals.length };
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" }, flows: { type: "string" }, seeds: { type: "string" }, variants: { type: "string" } } });
  if (!values.out) throw new Error("usage: node research/v04/exit-lc-f0.mjs --out rows.json [--flows 1200,600] [--seeds 1,2,3] [--variants off,room,gap,window,all]");
  const flows = (values.flows ?? "1200,600").split(",").map(Number);
  const seeds = (values.seeds ?? "1,2,3").split(",").map(Number);
  const variants = values.variants ? values.variants.split(",") : EXIT_LC_VARIANTS;
  const rows = [];
  for (const flow of flows) for (const variant of variants) for (const seed of seeds) {
    const started = Date.now();
    const row = await runF0({ flow, seed, variant });
    row.elapsed_s = +((Date.now() - started) / 1000).toFixed(1);
    rows.push(row);
    writeFileSync(values.out, JSON.stringify(rows, null, 1));
    console.log(`flow ${flow} ${variant} seed ${seed}: exit ${row.exit_code} lane2 ${row.completed["through-2"]} lane1 ${row.completed["through-1"]} lane0 ${row.completed["through-0"]} /${row.exit_cars["through-2"]} unfinished ${row.unfinished} contacts ${row.contacts} touches ${row.touches} ${row.elapsed_s}s`);
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch(error => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
