// v0.4 Task 7, Step 1: probe the acceleration-lane merge on the C++ core with the fixed gap rule (no code change in the core).
// Fixture (plan T7 step 1, [assumption] demand levels): the T3 F0 fixture (research/v04/probe-set.mjs f0Poisson: 3 lanes, entrance
// at 300 m, ramp 150 m, mainline 1,800 veh/h, ramp 600 veh/h), acceleration_lane dead-end (the only mode in which a ramp car needs a
// required transfer, so the only mode in which a gap rule applies), seeds 1 to 3, 300 s admission, 600 s run.
//   node research/v04/merge-probe.mjs [--out rows.json]       (JUNCTION_CORE_CLI must be set)
// Reports per seed: ramp cars spawned/merged/completed, lane_change_blocked reasons for the entrance zone, merge stations (how far
// into the zone the first lane_change_start happened), vehicles holding at the zone end, stall seconds (> 60 s below 0.1 m/s).
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { f0Poisson } from "./probe-set.mjs";
import { writeProbePackage } from "./probe.mjs";

const STALL_S = 60, STILL_MPS = 0.1; // the plan's A4 [assumption] values
const ZONE = "req-e1";

const quantile = (values, q) => { if (!values.length) return null; const s = [...values].sort((a, b) => a - b); return +s[Math.min(s.length - 1, Math.floor(q * s.length))].toFixed(2); };
const bump = (map, key, by = 1) => { map[key] = (map[key] ?? 0) + by; };

export async function mergeProbe(seed, { acceleration_lane = "dead-end", scale = 1, cli = process.env.JUNCTION_CORE_CLI } = {}) {
  const scenario = await f0Poisson(acceleration_lane, false, seed, { scale });
  const zone = scenario.map.lane_change_zones.find(z => z.id === ZONE);
  const zoneEnd = zone.source_s_m[1];
  const root = mkdtempSync(join(tmpdir(), "v04-t7-"));
  const dir = join(root, "pkg");
  try {
    await writeProbePackage(scenario, dir);
    const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
    const closed = new Promise(done => child.on("close", done));
    let stepS = 0.1;
    const row = { seed, acceleration_lane, scale, zone: ZONE, zone_source_s_m: zone.source_s_m, spawned: 0, completed: 0, active_at_end: 0,
      ramp_cars: 0, ramp_completed: 0, intents: 0, starts: 0, ends: 0, blocked_events: {}, blocked_agents: {}, start_station_m: null,
      start_remaining_m: null, holding_agents: 0, holding_seconds_max: 0, hold_remaining_m: null, stalls: [], contacts: 0, tolerated_touches: 0, max_step_m: 0 };
    const rampIds = new Set(), blockedBy = {}, startS = [], hold = new Map(), holdRemaining = [], holders = new Set();
    const last = new Map(), still = new Map();
    for await (const text of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
      if (!text) continue;
      const r = JSON.parse(text);
      if (r.type === "scene") { stepS = r.manifest.step_ns / 1e9; continue; }
      if (r.type !== "frame") continue;
      const tick = r.observation.tick;
      for (const e of r.events) {
        if (e.type === "spawn") { row.spawned += 1; if (e.agent_id.includes("ramp-e1>")) rampIds.add(e.agent_id); }
        else if (e.type === "despawn" && e.reason === "route_completed") { row.completed += 1; if (rampIds.has(e.agent_id)) row.ramp_completed += 1; }
        else if (e.type === "contact") row.contacts += 1;
        else if (e.type === "tolerated_touch") row.tolerated_touches += 1;
        else if (e.zone_id === ZONE && e.type === "lane_change_intent") row.intents += 1;
        else if (e.zone_id === ZONE && e.type === "lane_change_start") { row.starts += 1; startS.push(e.source_s_m); }
        else if (e.zone_id === ZONE && e.type === "lane_change_end") row.ends += 1;
        else if (e.zone_id === ZONE && e.type === "lane_change_blocked") { bump(row.blocked_events, e.reason); (blockedBy[e.reason] ??= new Set()).add(e.agent_id); }
      }
      for (const a of r.observation.agents) {
        const p = last.get(a.id);
        if (p) { const step = Math.hypot(a.position_m[0] - p[0], a.position_m[1] - p[1], (a.position_m[2] ?? 0) - (p[2] ?? 0)); if (step > row.max_step_m) row.max_step_m = +step.toFixed(3); }
        last.set(a.id, a.position_m);
        const speed = Math.hypot(...a.velocity_mps);
        if (speed < STILL_MPS) {
          const s = still.get(a.id) ?? { from: tick, lane: a.lane_id, wait: null, s: a.s_m };
          s.wait = a.wait_reason ?? s.wait; s.lane = a.lane_id; s.s = a.s_m; still.set(a.id, s);
          if (a.lane_id === "ramp-e1" && a.wait_reason === "required_lane_change") { holders.add(a.id); hold.set(a.id, Math.max(hold.get(a.id) ?? 0, (tick - s.from) * stepS)); holdRemaining.push(zoneEnd - a.s_m); }
        } else if (still.has(a.id)) {
          const s = still.get(a.id); if ((tick - s.from) * stepS > STALL_S) row.stalls.push({ agent_id: a.id, lane_id: s.lane, seconds: +((tick - s.from) * stepS).toFixed(1), wait_reason: s.wait });
          still.delete(a.id);
        }
      }
      row.active_at_end = r.observation.agents.length;
    }
    await closed;
    for (const [id, s] of still) row.stalls.push({ agent_id: id, lane_id: s.lane, seconds: null, wait_reason: s.wait, open_at_end: true });
    row.ramp_cars = rampIds.size;
    for (const [reason, ids] of Object.entries(blockedBy)) row.blocked_agents[reason] = ids.size;
    row.start_station_m = { n: startS.length, min: quantile(startS, 0), median: quantile(startS, 0.5), max: quantile(startS, 0.999) };
    row.start_remaining_m = { min: quantile(startS.map(s => zoneEnd - s), 0), median: quantile(startS.map(s => zoneEnd - s), 0.5), max: quantile(startS.map(s => zoneEnd - s), 0.999) };
    row.holding_agents = holders.size;
    row.holding_seconds_max = +Math.max(0, ...hold.values()).toFixed(1);
    row.hold_remaining_m = { n: holdRemaining.length, min: quantile(holdRemaining, 0), median: quantile(holdRemaining, 0.5) };
    return row;
  } finally { rmSync(root, { recursive: true, force: true }); }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const out = process.argv.includes("--out") ? process.argv[process.argv.indexOf("--out") + 1] : null;
  const rows = [];
  for (const seed of [1, 2, 3]) { const row = await mergeProbe(seed); rows.push(row); console.log(JSON.stringify(row)); }
  if (out) writeFileSync(out, `${JSON.stringify(rows, null, 2)}\n`);
}
