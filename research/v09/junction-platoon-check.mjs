// v0.9 Task 14 (K-522, Junction side): is closed_loop leader_headway_s a NET time gap? Registered before any run in
// docs/superpowers/research/2026-12-09-v09-rules-register.md ("T14 registration", part B).
//   prediction  (front-to-front distance - L - gap_m) / v  ==  leader_headway_s   (within one step dt)
// Synthetic only: a single-lane straight approach, 20 identical cars (leader desired speed v, followers 40 m/s), entering 3.0 s apart at
// v; per-vehicle headway and gap_m through closed_loop.behaviour_source = library-v1 (profile override). The C++ core
// (junction_core_cli) runs it; the steady window is the last 30 s. No field data is read.
//
// Usage (repository root, Node 24, JUNCTION_CORE_CLI set):  node research/v09/junction-platoon-check.mjs --out FILE [--design half|complement|motorcycle]
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { buildAmitThroughGeometry } from "../amit-corridor-geometry.mjs";
import { writeCorridorPackage } from "../corridor-package.mjs";
import { cppClosedLoop, streamCore, writeCppPackage } from "../../parity/amit-run-cpp.mjs";
import { markings } from "../../parity/test-support.mjs";
import { ENTRY_GAP_S, FOLLOWER_MAX_SPEED, PLATOON, RUN_S, SETTLED_RANGE_MPS, WINDOW_S } from "./sumo-platoon-check.mjs";

export const STEP_NS = 100_000_000;
export const LEVELS = { headway: [1.0, 1.5], speed: [15, 25], gap: [1.0, 2.5] };
export const LENGTH_M = { car: 4.63, motorcycle: 1.8 }; // native/core/world/profile.h
export const PROFILE = { car: { acceleration_mps2: 2.4, braking_mps2: 4.0 }, motorcycle: { acceleration_mps2: 3.0, braking_mps2: 3.5 } }; // profile.h
const DT = STEP_NS / 1e9;

export const designPoints = type => LEVELS.headway.flatMap(headway => LEVELS.speed.flatMap(speed => LEVELS.gap.map(gap => ({ type, headway, speed, gap }))));

const median = values => { const v = [...values].sort((a, b) => a - b); return v.length % 2 ? v[(v.length - 1) / 2] : (v[v.length / 2 - 1] + v[v.length / 2]) / 2; };

/** Pure. Steady net and total gaps from per-tick rows [{ t, ids: Map id -> { x, speed } }] (x = distance along the lane), leader first in `order`. */
export function steadyGaps(order, ticks, { length, gap, windowS = WINDOW_S, settledRange = SETTLED_RANGE_MPS }) {
  const end = ticks.at(-1).t;
  const window = ticks.filter(row => row.t > end - windowS - 1e-9);
  const followers = [];
  for (let k = 1; k < order.length; k++) {
    const rows = window.filter(row => row.ids.has(order[k]) && row.ids.has(order[k - 1]));
    if (!rows.length) continue;
    const speeds = rows.map(row => row.ids.get(order[k]).speed);
    const total = rows.map((row, i) => (row.ids.get(order[k - 1]).x - row.ids.get(order[k]).x) / speeds[i]);
    followers.push({ id: order[k], total_s: median(total), net_s: median(total) - (length + gap) / median(speeds), speed_range_mps: Math.max(...speeds) - Math.min(...speeds),
      settled: Math.max(...speeds) - Math.min(...speeds) < settledRange });
  }
  const settled = followers.filter(row => row.settled);
  return { settled: settled.length, total_s: settled.length ? median(settled.map(r => r.total_s)) : null, net_s: settled.length ? median(settled.map(r => r.net_s)) : null,
    spread_s: settled.length ? Math.max(...settled.map(r => r.net_s)) - Math.min(...settled.map(r => r.net_s)) : null, followers };
}

async function writePackage(dir, point) {
  const { map, observation } = buildAmitThroughGeometry(markings(), { approachLengthM: 4500 });
  const ticks = Math.round(RUN_S / DT);
  const arrivals = Array.from({ length: PLATOON }, (_, i) => ({ id: `p${String(i).padStart(2, "0")}`, type: point.type, tick: 1 + Math.round(i * ENTRY_GAP_S / DT),
    start_lane_id: "approach", end_lane_id: "departure", desired_mps: i === 0 ? point.speed : FOLLOWER_MAX_SPEED, entry_speed_mps: point.speed, entry_front_s_m: 10,
    profile: { ...PROFILE[point.type], gap_m: point.gap, leader_headway_s: point.headway } }));
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "v09-t14-platoon", site_id: "X01", coordinate_frame: map.coordinate_frame, step_ns: STEP_NS, duration_ticks: ticks,
      source: { recording_id: "X01-01", derived: "single-through-boundary-demand-v1" },
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", behaviour_source: "library-v1",
        study: { fitted_on: "X01-01", desired_mps: { car: 13, motorcycle: 14 }, monitoring: observation,
          g15: { schema: "g15-package-v1", clip: "X01-01", site: "X01", dataset_id: null, synthetic: true, insertion: "line12", entry_offset_m: 12,
            start_rule: { jitter_m: 0.25, window_m: 30 }, field_entry_mps: Object.fromEntries(arrivals.map(row => [row.id, row.entry_speed_mps])) } } } },
    map, arrivals,
    signalIntervals: [{ signal_group_id: "AT", tick: 0, until_tick: ticks + 1, state: "green", source: "fixture" }],
  };
  mkdirSync(dir, { recursive: true });
  return writeCorridorPackage(scenario, join(dir, "platoon"));
}

export async function runPoint(point, cli = process.env.JUNCTION_CORE_CLI) {
  const dir = mkdtempSync(join(tmpdir(), "v09-t14-jplat-"));
  const manifest = await writePackage(dir, point);
  const closedLoop = cppClosedLoop(JSON.parse(readFileSync(manifest, "utf8")).closed_loop, {}, "off");
  const folder = join(dir, "core");
  writeCppPackage(manifest, folder, closedLoop);
  const ticks = [];
  let events = 0;
  await streamCore(cli, folder, record => {
    if (record.type !== "frame") return;
    events += record.events.length;
    ticks.push({ t: record.observation.tick * DT, ids: new Map(record.observation.agents.map(a => [a.id, { x: a.position_m[0], speed: Math.hypot(...a.velocity_mps) }])) });
  });
  const order = Array.from({ length: PLATOON }, (_, i) => `p${String(i).padStart(2, "0")}`);
  const steady = steadyGaps(order, ticks, { length: LENGTH_M[point.type], gap: point.gap });
  const speeds = steady.followers.filter(f => f.settled);
  return { point, length_m: LENGTH_M[point.type], predicted_net_s: point.headway, predicted_total_s: point.headway + (LENGTH_M[point.type] + point.gap) / point.speed,
    measured_net_s: steady.net_s, measured_total_s: steady.total_s, abs_diff_net_s: steady.net_s === null ? null : Math.abs(steady.net_s - point.headway),
    settled_followers: steady.settled, spread_net_s: steady.spread_s, events, followers: speeds.length ? undefined : steady.followers };
}

async function main(argv) {
  const flag = (name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
  const type = flag("--design", "half") === "motorcycle" ? "motorcycle" : "car";
  const results = [];
  for (const point of designPoints(type)) results.push(await runPoint(point));
  const verdict = { max_abs_diff_net_s: Math.max(...results.map(r => r.abs_diff_net_s)), tolerance_s: DT, holds: results.every(r => r.abs_diff_net_s <= DT + 1e-9) };
  const report = { schema: "v09-junction-platoon-check-v1", step_s: DT, run_s: RUN_S, window_s: WINDOW_S, type, results, verdict };
  const out = flag("--out");
  if (out) writeFileSync(out, `${JSON.stringify(report, null, 2)}\n`);
  console.log(JSON.stringify({ verdict, points: results.map(r => ({ ...r.point, pred_net: r.predicted_net_s, net: r.measured_net_s, total: r.measured_total_s, pred_total: r.predicted_total_s, settled: r.settled_followers, spread: r.spread_net_s, events: r.events })) }, null, 1));
}

if (process.argv[1] && resolve(process.argv[1]) === new URL(import.meta.url).pathname) await main(process.argv.slice(2));
