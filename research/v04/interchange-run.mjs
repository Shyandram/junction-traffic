// v0.4 T10a: run one F1 interchange (diamond, trumpet, parclo_a2) on junction_core_cli and reduce the JSONL protocol-1 stream to the compact run
// shape research/v04/interchange-gates.mjs reads. Nothing here is a model value: the geometry, rules (acceleration_lane "dead-end") and demand
// are the committed F1 fixtures research/g12-interchanges/<type>.json, loaded through loadInterchangeFixture.
//
//   runInterchange({ type, seed, switches?, duration_ticks?, demand_scale?, cli?, keep_dir? }) -> run
//   run = { type, seed, exit_code, stderr, end_reason, step_s, duration_ticks, hash, admitted, pending_final, frames, events, lanes,
//           through_lane_ids, flows }
// `hash` is the sha256 of the whole stdout stream. `switches` is the closed_loop.freeway block (absent by default: the interchange fixtures need
// none of the T4 class switches, their ramp traffic is car only). `missed_exit: true` (T10c) sends { version: "g12-v1" } when `switches` is absent. The closed loop is the one F1 uses (freeway-interchange-cli.mjs:11) plus the
// T6 key, which makes the C++ loader plan the transfers after successor lanes.
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";

import { assembleInterchange, interchangeScenario } from "../freeway-interchange.mjs";
import { buildInterchangeSpec, loadInterchangeFixture } from "../freeway-interchange-templates.mjs";
import { writeFreewayPackage } from "../freeway-package.mjs";
import { exitLcConfig } from "./exit-lc.mjs";

export const INTERCHANGE_RUN_TYPES = Object.freeze(["diamond", "trumpet", "parclo_a2"]);
export const DEFAULT_DURATION_TICKS = 6000; // plan T10a: 600 s run, 180 s demand (the fixture's duration_s)
const CLOSED_LOOP = { following: "leader-braking-v1", leader_headway_s: 1, required_successor_transfer_routes: true };
// v0.4 T10c: the block with no class switch. Its presence is what lets the C++ loader accept a missed-exit continuation equal to the start lane
// (scenario.cpp own_lane, V-08), so the F1 arrival builder emits that continuation for exiting through-lane cars. Opt-in: `missed_exit: true`, or "all" to keep the continuation on exit-then-merge routes too (the
// T10a runs and tests, without it, send no block, as before).
const MISSED_EXIT_BLOCK = { version: "g12-v1" };

// T10b: `continuations: false` keeps the arrivals free of a missed-exit continuation although a closed_loop.freeway block is present (the default
// puts them on exactly when the block is present), so weave_priority can be run on arrivals that carry none. `yield_decel_mps2` (V-05) is written onto
// every required zone (no trigger); the C++ loader refuses it without closed_loop.freeway.cooperative_yield.
// v0.4 T16: `missed_exit: "exit-zones"` gives every arrival the continuation (as "all") and applies it at the required zones of an exit only
// (register V-17: the rule missed_exit_scope marks the exit zones, the block key closed_loop.freeway.missed_exit_scope makes the core read the marks).
// v0.4 T15: `exit_lc` ("room", "gap", "window" or "all", research/v04/exit-lc.mjs) turns on the exit lane-change rules V-14 to V-16; absent or "off" changes nothing.
export function buildInterchangeScenario({ type, seed, switches, missed_exit = false, continuations, yield_decel_mps2, duration_ticks = DEFAULT_DURATION_TICKS, demand_scale = 1, exit_lc = "off" }) {
  const loaded = loadInterchangeFixture(type);
  const { params, demand } = loaded;
  const lc = exitLcConfig(exit_lc);
  const exitOnly = missed_exit === "exit-zones";
  const rules = exit_lc === "off" && !exitOnly ? loaded.rules : { ...loaded.rules, ...lc.rules, ...(exitOnly && { missed_exit_scope: "exit-zones" }) };
  if (exit_lc !== "off") switches = { ...switches, ...lc.freeway };
  if (exitOnly) switches = { ...(switches ?? MISSED_EXIT_BLOCK), missed_exit_scope: "exit-zones" };
  const ic = assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
  const scaled = demand_scale === 1 ? demand : { ...demand, flows: demand.flows.map(flow => ({ ...flow, veh_per_h: flow.veh_per_h * demand_scale })) };
  const freeway = switches ?? (missed_exit ? MISSED_EXIT_BLOCK : undefined);
  const closed_loop = { ...CLOSED_LOOP, ...(freeway && { freeway }) };
  const scenario = interchangeScenario(ic, { demand: scaled, duration_ticks, seed, closed_loop,
    ...(missed_exit === "all" || exitOnly ? { missed_exit_continuation: "all" } : !missed_exit && continuations === false && { missed_exit_continuation: false }) });
  if (yield_decel_mps2 !== undefined) for (const zone of scenario.map.lane_change_zones) if (zone.trigger === undefined) zone.yield_decel_mps2 = yield_decel_mps2;
  return { scenario, rules, ic };
}

async function stream(cli, dir) {
  const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
  const hash = createHash("sha256");
  let stderr = "";
  child.stderr.on("data", chunk => { if (stderr.length < 4000) stderr += chunk; });
  child.stdout.on("data", chunk => hash.update(chunk));
  const closed = new Promise(done => child.on("close", code => done(code)));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });
  const out = { frames: [], events: [], end_reason: null, step_s: null, duration_ticks: null, pending_final: 0 };
  for await (const text of lines) {
    if (!text) continue;
    const row = JSON.parse(text);
    if (row.type === "scene") { out.step_s = row.manifest.step_ns / 1e9; out.duration_ticks = row.manifest.duration_ticks; continue; }
    if (row.type !== "frame") continue;
    const { tick } = row.observation;
    out.frames.push({ tick, agents: row.observation.agents.map(a => ({
      id: a.id, type: a.type, lane_id: a.lane_id ?? null, s_m: a.s_m ?? null, position_m: a.position_m, speed_mps: Array.isArray(a.velocity_mps) ? Math.hypot(...a.velocity_mps) : Number.NaN,
      wait_reason: a.wait_reason ?? null })) });
    for (const event of row.events) out.events.push({ tick, ...event });
    out.pending_final = pendingCount(row.observation.pending);
    if (row.done) out.end_reason = row.end_reason;
  }
  const code = await closed;
  return { ...out, exit_code: code, stderr: stderr.trim(), hash: hash.digest("hex") };
}

// observation.pending is a count or a list of arrivals not yet admitted (absent when none).
const pendingCount = pending => Array.isArray(pending) ? pending.length : Number.isFinite(pending) ? pending : 0;

export async function runInterchange(options) {
  const cli = options.cli ?? process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("runInterchange needs a cli option or JUNCTION_CORE_CLI");
  const { scenario } = buildInterchangeScenario(options);
  const root = options.keep_dir ? null : mkdtempSync(join(tmpdir(), "v04-ic-"));
  const dir = options.keep_dir ? resolve(options.keep_dir) : join(root, "pkg");
  try {
    await writeFreewayPackage(scenario, dir, { cli });
    const out = await stream(cli, dir);
    const lanes = scenario.map.lanes.map(lane => ({ id: lane.id, speed_limit_mps: lane.speed_limit_mps, speed_limit_by_type_mps: lane.speed_limit_by_type_mps,
      allowed_types: lane.allowed_types, element_role: lane.element_role }));
    return { type: options.type, seed: options.seed, ...out, admitted: scenario.arrivals.length, lanes,
      through_lane_ids: lanes.filter(lane => lane.element_role === "through").map(lane => lane.id), arrivals: scenario.arrivals };
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}
