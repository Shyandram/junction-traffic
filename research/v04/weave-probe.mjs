// v0.4 T9: probe of required-transfer stalls on the C++ core (plan 2026-12-08-v04-freeway-cpp.md Task 9 Step 1, and the 12-08 controller extension).
// It runs a scenario package through junction_core_cli, reduces the JSONL stream, and reports for every waiting required-transfer vehicle:
// how long it waited between lane_change_intent and lane_change_start (or until the end), the lane_change_blocked reasons it met, the last
// gap against the required gap, who the blocker was and how fast, plus the stationary episodes (below 0.1 m/s for more than 60 s, the plan's A4
// [assumption]) and, for the episodes still open at the end, the wait graph (who each stationary agent waits for).
// It adds no model value and changes nothing in the core. Thresholds here are probe thresholds, not model values.
//   analyse(run, options) -> report;  runScenario(scenario, { cli, switches }) -> run;  the CLI main runs the three controller-extension cases:
//   node research/v04/weave-probe.mjs <case> [--seeds 1,2,3] [--out file.json]    case: f3-heavy | diamond | parclo_a2 | weave
// (JUNCTION_CORE_CLI must be set.)
import { spawn } from "node:child_process";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

export const STALL_S = 60; // the plan's A4 stall time [assumption]
export const STILL_MPS = 0.1;
export const WAIT_REPORT_S = 10; // a required-transfer wait is listed when it lasts this long (probe threshold)

const round = (value, digits = 1) => (Number.isFinite(value) ? +value.toFixed(digits) : null);
const bump = (map, key, by = 1) => { map[key] = (map[key] ?? 0) + by; };

// Streams one package directory through the CLI. Returns { frames: [{ tick, agents: [{ id, lane_id, s_m, speed_mps, wait_reason }] }], events: [{ tick, ... }], ... }.
export async function streamPackage(cli, dir) {
  const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += chunk; });
  const closed = new Promise(done => child.on("close", code => done(code)));
  const out = { frames: [], events: [], end_reason: null, step_s: 0.1, duration_ticks: null };
  for await (const text of createInterface({ input: child.stdout, crlfDelay: Infinity })) {
    if (!text) continue;
    const row = JSON.parse(text);
    if (row.type === "scene") { out.step_s = row.manifest.step_ns / 1e9; out.duration_ticks = row.manifest.duration_ticks; continue; }
    if (row.type !== "frame") continue;
    const { tick } = row.observation;
    out.frames.push({ tick, agents: row.observation.agents.map(a => ({ id: a.id, type: a.type, lane_id: a.lane_id ?? null, s_m: a.s_m ?? null,
      position_m: a.position_m, speed_mps: Array.isArray(a.velocity_mps) ? Math.hypot(...a.velocity_mps) : Number.NaN, wait_reason: a.wait_reason ?? null })) });
    for (const event of row.events) out.events.push({ tick, ...event });
    if (row.done) out.end_reason = row.end_reason;
  }
  return { ...out, exit_code: await closed, stderr: stderr.trim() };
}

export async function runScenario(scenario, { cli = process.env.JUNCTION_CORE_CLI } = {}) {
  const { writeFreewayPackage } = await import("../freeway-package.mjs");
  const root = mkdtempSync(join(tmpdir(), "v04-t9-"));
  try {
    await writeFreewayPackage(scenario, join(root, "pkg"), { cli });
    return await streamPackage(cli, join(root, "pkg"));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
}

export function analyse(run, { stall_s = STALL_S, wait_report_s = WAIT_REPORT_S } = {}) {
  const step = run.step_s;
  const spawned = new Set(), completed = new Set();
  const events = { contact: 0, tolerated_touch: 0, missed_exit: 0, lane_change_end: 0 };
  const intents = new Map(); // agent -> { zone, from_tick, start_tick, blocked: {reason: n}, last_block, blocker_speeds }
  const waitsDone = [];
  const lastState = new Map(); // id -> { lane_id, s_m, speed_mps, wait_reason, tick }
  const byTick = new Map(run.events.map(e => [e.tick, null]));
  const eventsAt = new Map();
  for (const event of run.events) { if (!eventsAt.has(event.tick)) eventsAt.set(event.tick, []); eventsAt.get(event.tick).push(event); }
  const still = new Map(); // id -> { from, lane_id, s_m, wait }
  const stillTicks = new Map(); // id -> ticks below STILL_MPS while on the road
  const stalls = [];
  const closeStall = (id, s, tick, open) => {
    const seconds = (tick - s.from) * step;
    if (seconds > stall_s) stalls.push({ agent_id: id, lane_id: s.lane_id, s_m: round(s.s_m), seconds: round(seconds), wait_reason: s.wait, from_tick: s.from, open_at_end: open });
  };
  let maxStep = 0;
  const lastPos = new Map();
  for (const frame of run.frames) {
    const { tick } = frame;
    // Events first, with the speeds of the previous frame as the blockers' state.
    for (const event of eventsAt.get(tick) ?? []) {
      if (event.type === "spawn") spawned.add(event.agent_id);
      else if (event.type === "despawn" && event.reason === "route_completed") completed.add(event.agent_id);
      else if (event.type in events) events[event.type] += 1;
      else if (event.type === "lane_change_intent") {
        intents.set(event.agent_id, { zone: event.zone_id, from_tick: tick, start_tick: null, blocked: {}, last_block: null, blocker_speeds: [], first_speed: null });
      } else if (event.type === "lane_change_blocked") {
        const w = intents.get(event.agent_id);
        if (!w) continue;
        bump(w.blocked, event.reason);
        const blocker = event.blocker_id ? lastState.get(event.blocker_id) : null;
        w.last_block = { tick, reason: event.reason, blocker_id: event.blocker_id ?? null, gap_m: round(event.gap_m), required_gap_m: round(event.required_gap_m),
          blocker_speed_mps: blocker ? round(blocker.speed_mps) : null, blocker_wait: blocker?.wait_reason ?? null, blocker_lane: blocker?.lane_id ?? null };
        if (event.reason === "target_follower" && blocker) w.blocker_speeds.push(blocker.speed_mps);
        if (event.reason === "target_follower" && Number.isFinite(event.gap_m)) (w.follower_ratios ??= []).push(event.gap_m / event.required_gap_m);
        if (Number.isFinite(event.gap_m) && Number.isFinite(event.required_gap_m)) (w.ratios ??= []).push(event.gap_m / event.required_gap_m);
      } else if (event.type === "lane_change_start") {
        const w = intents.get(event.agent_id);
        if (w && w.start_tick === null) { w.start_tick = tick; w.start_speed_mps = round(event.speed_mps); waitsDone.push([event.agent_id, w]); }
      } else if (event.type === "missed_exit") {
        const w = intents.get(event.agent_id);
        if (w) w.missed_exit_tick = tick;
      }
    }
    for (const a of frame.agents) {
      const before = lastPos.get(a.id);
      if (before) maxStep = Math.max(maxStep, Math.hypot(a.position_m[0] - before[0], a.position_m[1] - before[1], (a.position_m[2] ?? 0) - (before[2] ?? 0)));
      lastPos.set(a.id, a.position_m);
      lastState.set(a.id, { lane_id: a.lane_id, s_m: a.s_m, speed_mps: a.speed_mps, wait_reason: a.wait_reason, tick });
      if (a.speed_mps < STILL_MPS) {
        stillTicks.set(a.id, (stillTicks.get(a.id) ?? 0) + 1);
        const s = still.get(a.id) ?? { from: tick, lane_id: a.lane_id, s_m: a.s_m, wait: null };
        s.lane_id = a.lane_id; s.s_m = a.s_m; s.wait = a.wait_reason ?? s.wait; still.set(a.id, s);
      } else if (still.has(a.id)) { closeStall(a.id, still.get(a.id), tick, false); still.delete(a.id); }
    }
    for (const id of [...still.keys()]) if (!frame.agents.some(a => a.id === id) && lastState.get(id).tick !== tick) { closeStall(id, still.get(id), tick, false); still.delete(id); }
  }
  const lastTick = run.frames.at(-1)?.tick ?? 0;
  for (const [id, s] of still) closeStall(id, s, lastTick + 1, true);
  // Waits: intent to start, or intent to the end for an agent that never started (or to its missed exit).
  const waits = [];
  for (const [id, w] of intents) {
    const end = w.start_tick ?? w.missed_exit_tick ?? lastTick + 1;
    const gone = w.start_tick === null && lastState.get(id)?.tick !== lastTick; // left the road without a start (completed or missed exit)
    const seconds = (end - w.from_tick) * step;
    const ratios = w.ratios ?? [];
    waits.push({ agent_id: id, zone: w.zone, seconds: round(seconds), still_s: round((stillTicks.get(id) ?? 0) * step), ended: w.start_tick !== null ? "lane_change_start" : w.missed_exit_tick ? "missed_exit" : gone ? "left" : "open_at_end",
      blocked: w.blocked, last_block: w.last_block,
      min_ratio: ratios.length ? round(Math.min(...ratios), 2) : null, median_ratio: ratios.length ? round([...ratios].sort((x, y) => x - y)[Math.floor(ratios.length / 2)], 2) : null,
      follower_ratio_median: w.follower_ratios ? round([...w.follower_ratios].sort((x, y) => x - y)[Math.floor(w.follower_ratios.length / 2)], 2) : null,
      follower_ratio_max: w.follower_ratios ? round(Math.max(...w.follower_ratios), 2) : null,
      median_follower_speed_mps: w.blocker_speeds.length ? round([...w.blocker_speeds].sort((x, y) => x - y)[Math.floor(w.blocker_speeds.length / 2)]) : null,
      start_speed_mps: w.start_speed_mps ?? null });
  }
  const longWaits = waits.filter(w => w.seconds >= wait_report_s).sort((a, b) => b.seconds - a.seconds);
  // Wait graph at the end: every stationary agent with the agent it waits for (its last blocker, if it is still in a required-transfer wait).
  const graph = [];
  for (const stall of stalls.filter(s => s.open_at_end)) {
    const w = intents.get(stall.agent_id);
    const blocker = w?.last_block?.blocker_id ?? null;
    const bs = blocker ? lastState.get(blocker) : null;
    graph.push({ agent_id: stall.agent_id, lane_id: stall.lane_id, s_m: stall.s_m, wait_reason: stall.wait_reason, zone: w?.zone ?? null, blocker, blocker_lane: bs?.lane_id ?? null,
      blocker_wait: bs?.wait_reason ?? null, blocker_speed_mps: bs ? round(bs.speed_mps) : null, blocked_reason: w?.last_block?.reason ?? null });
  }
  const byReason = {};
  for (const s of stalls) bump(byReason, s.wait_reason ?? "none");
  const waitSeconds = waits.filter(w => w.ended === "lane_change_start").map(w => w.seconds).sort((a, b) => a - b);
  return {
    spawned: spawned.size, completed: completed.size, active_at_end: run.frames.at(-1)?.agents.length ?? 0, ...events, max_step_m: round(maxStep, 3),
    end_reason: run.end_reason, stalls: stalls.length, stall_by_reason: byReason, stall_rows: stalls.slice(0, 40),
    waits: waits.length, waits_started: waitSeconds.length, wait_s_median: waitSeconds.length ? waitSeconds[Math.floor(waitSeconds.length / 2)] : null,
    wait_s_max_started: waitSeconds.at(-1) ?? null, waits_open_or_missed: waits.filter(w => w.ended !== "lane_change_start" && w.ended !== "left").length,
    long_waits: longWaits.slice(0, 40), wait_graph: graph.slice(0, 40)
  };
}

async function main() {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: { seeds: { type: "string", default: "1,2,3" }, out: { type: "string" }, density: { type: "string", default: "heavy" }, nose: { type: "string" }, continuations: { type: "boolean", default: false }, switches: { type: "string" } } });
  const [name] = positionals;
  const seeds = values.seeds.split(",").map(Number);
  const rows = [];
  for (const seed of seeds) {
    const { scenarioFor } = await import("./weave-probe-cases.mjs");
    const { scenario, extra } = await scenarioFor(name, seed, { density: values.density, nose_m: values.nose ? Number(values.nose) : undefined, switches: values.switches ? JSON.parse(values.switches) : undefined, continuations: values.continuations });
    const run = await runScenario(scenario);
    if (run.exit_code !== 0) { rows.push({ case: name, seed, error: run.stderr }); console.log(JSON.stringify(rows.at(-1))); continue; }
    rows.push({ case: name, seed, ...extra, ...analyse(run) });
    console.log(JSON.stringify({ case: name, seed, spawned: rows.at(-1).spawned, completed: rows.at(-1).completed, stalls: rows.at(-1).stalls, wait_max: rows.at(-1).wait_s_max_started,
      open: rows.at(-1).waits_open_or_missed, contacts: rows.at(-1).contact, touches: rows.at(-1).tolerated_touch, missed_exit: rows.at(-1).missed_exit }));
  }
  if (values.out) writeFileSync(values.out, `${JSON.stringify(rows, null, 1)}\n`);
}

if (process.argv[1] === fileURLToPath(import.meta.url)) main();
