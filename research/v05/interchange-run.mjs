// v0.5 T5, T8, T11 (merged by the controller after the T2b probe): run the eight interchange types v0.4 did not gate (ddi, spui, double_c, basketweave,
// cloverleaf_cd, stack, turbine, directional_y) on junction_core_cli and evaluate the v0.4 gates A1 to A6 (research/v04/interchange-gates.mjs, unchanged).
// Nothing here is a model value: geometry, rules and demand are the committed fixtures research/g12-interchanges/<type>.json; no demand, signal timing,
// geometry or constant is changed. research/v04/* is not edited; the scenario builder below repeats the v0.4 one (research/v04/interchange-run.mjs
// buildInterchangeScenario) with one more template rule, and a test checks that without that rule the two builders give the same scenario.
//
// Configurations (named, nothing else is tuned):
//   rec           the v0.4 recommended configuration (final gate section 5): closed_loop.freeway { version "g12-v1", required_room "relative-braking-v1",
//                 missed_exit_scope "exit-zones" }, template rules missed_exit_scope "exit-zones" and exit_gap_policy "relative-braking-v1"
//   rec+entrance  rec plus the template rule entrance_gap_policy "relative-braking-v1" (register W-09: the V-15 scope extended to entrance zones; unsigned, default off)
//
//   runInterchangeV05({ type, seed, config = "rec", duration_ticks?, demand_scale?, cli?, keep_dir? }) -> run (the v0.4 run shape: frames, events, hash, lanes, ...)
//   gateRow(run, gates, config) -> one JSON row of the gate table (A1 to A6, stalls with their mechanism, completion, exit counts, through speed, drain)
// CLI (one run at a time, under thermal-run):
//   node research/v05/interchange-run.mjs --out rows.json [--types a,b] [--seeds 1,2,3] [--configs rec,rec+entrance] [--no-repeat]
import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { parseArgs } from "node:util";

import { assembleInterchange, interchangeScenario } from "../freeway-interchange.mjs";
import { buildInterchangeSpec, loadInterchangeFixture } from "../freeway-interchange-templates.mjs";
import { writeFreewayPackage } from "../freeway-package.mjs";
import { exitLcConfig } from "../v04/exit-lc.mjs";
import { evaluateGates } from "../v04/interchange-gates.mjs";

export const INTERCHANGE_RUN_TYPES_V05 = Object.freeze(["ddi", "spui", "double_c", "basketweave", "cloverleaf_cd", "stack", "turbine", "directional_y"]);
export const DEFAULT_DURATION_TICKS = 6000; // 600 s, 180 s of demand (the fixture's duration_s), as v0.4 T10a
const CLOSED_LOOP = { following: "leader-braking-v1", leader_headway_s: 1, required_successor_transfer_routes: true };
const CONFIGS = Object.freeze({
  rec: Object.freeze({ missed_exit: "exit-zones", exit_lc: "room+gap", entrance_gap: false }),
  "rec+entrance": Object.freeze({ missed_exit: "exit-zones", exit_lc: "room+gap", entrance_gap: true }),
});
export const CONFIG_NAMES = Object.freeze(Object.keys(CONFIGS));
export function configOf(name) {
  if (!Object.hasOwn(CONFIGS, name)) throw new Error(`unknown configuration: ${name}; expected one of ${CONFIG_NAMES.join(", ")}`);
  return { ...CONFIGS[name] };
}

// The v0.4 builder with `entrance_gap`. Same steps, same order; the only added line puts the template rule entrance_gap_policy in `rules`.
export function buildInterchangeScenarioV05({ type, seed, switches, missed_exit = "exit-zones", duration_ticks = DEFAULT_DURATION_TICKS, demand_scale = 1, exit_lc = "off", entrance_gap = false }) {
  const loaded = loadInterchangeFixture(type);
  const { params, demand } = loaded;
  const lc = exitLcConfig(exit_lc);
  const exitOnly = missed_exit === "exit-zones";
  const rules = exit_lc === "off" && !exitOnly && !entrance_gap ? loaded.rules
    : { ...loaded.rules, ...lc.rules, ...(exitOnly && { missed_exit_scope: "exit-zones" }), ...(entrance_gap && { entrance_gap_policy: "relative-braking-v1" }) };
  if (exit_lc !== "off") switches = { ...switches, ...lc.freeway };
  if (exitOnly) switches = { ...(switches ?? { version: "g12-v1" }), missed_exit_scope: "exit-zones" };
  const ic = assembleInterchange(buildInterchangeSpec(type, { ...params, rules }));
  const scaled = demand_scale === 1 ? demand : { ...demand, flows: demand.flows.map(flow => ({ ...flow, veh_per_h: flow.veh_per_h * demand_scale })) };
  const closed_loop = { ...CLOSED_LOOP, ...(switches && { freeway: switches }) };
  const scenario = interchangeScenario(ic, { demand: scaled, duration_ticks, seed, closed_loop, ...(exitOnly && { missed_exit_continuation: "all" }) });
  return { scenario, rules, ic };
}

// The JSONL protocol-1 stream reduced to the compact run shape of research/v04/interchange-gates.mjs (as research/v04/interchange-run.mjs stream()).
const pendingCount = pending => Array.isArray(pending) ? pending.length : Number.isFinite(pending) ? pending : 0;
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

export async function runInterchangeV05({ type, seed, config = "rec", cli = process.env.JUNCTION_CORE_CLI, keep_dir, ...rest }) {
  if (!cli) throw new Error("runInterchangeV05 needs a cli option or JUNCTION_CORE_CLI");
  const { scenario } = buildInterchangeScenarioV05({ type, seed, ...configOf(config), ...rest });
  const root = keep_dir ? null : mkdtempSync(join(tmpdir(), "v05-ic-"));
  const dir = keep_dir ? resolve(keep_dir) : join(root, "pkg");
  try {
    await writeFreewayPackage(scenario, dir, { cli });
    const out = await stream(cli, dir);
    const lanes = scenario.map.lanes.map(lane => ({ id: lane.id, speed_limit_mps: lane.speed_limit_mps, speed_limit_by_type_mps: lane.speed_limit_by_type_mps,
      allowed_types: lane.allowed_types, element_role: lane.element_role }));
    return { type, seed, config, ...out, admitted: scenario.arrivals.length, lanes,
      through_lane_ids: lanes.filter(lane => lane.element_role === "through").map(lane => lane.id), arrivals: scenario.arrivals };
  } finally {
    if (root) rmSync(root, { recursive: true, force: true });
  }
}

const countBy = (list, key) => { const out = {}; for (const row of list) { const k = row[key] ?? "none"; out[k] = (out[k] ?? 0) + 1; } return out; };

// One row of the gate table. Exit-bound = arrivals that carry a missed-exit continuation; taken = exit-bound minus `missed_exit` events (the probe's definition).
export function gateRow(run, gates) {
  const exitBound = run.arrivals.filter(a => a.missed_exit_end_lane_id !== undefined).length;
  const missed = run.events.filter(event => event.type === "missed_exit").length;
  return {
    type: run.type, seed: run.seed, config: run.config, exit_code: run.exit_code, stderr: run.stderr || undefined, hash: run.hash, repeat_hash: run.repeat_hash ?? null, admitted: run.admitted,
    gates: { A1: gates.A1.pass, A2: gates.A2.pass, A3: gates.A3.pass, A4: gates.A4.pass, A5: gates.A5.pass, A6: gates.A6.pass },
    contacts: gates.A3.contacts, tolerated_touches: gates.A3.tolerated_touches,
    stalls: gates.A4.stalls.map(s => ({ agent_id: s.agent_id, lane_id: s.lane_id, seconds: s.seconds, wait_reason: s.wait_reason, from_tick: s.from_tick })),
    exempt_stalls: gates.A4.exempt.length, exempt_by_reason: countBy(gates.A4.exempt, "wait_reason"),
    completed: gates.completion.completed, completion_rate: gates.completion.rate,
    exit_bound: exitBound, missed_exits: missed, exits_taken: exitBound - missed, exit_success: exitBound ? (exitBound - missed) / exitBound : null,
    through_speed_ratio: gates.soft.mean_through_speed.limit_ratio, drain: { pass: gates.soft.drain.pass, active: gates.soft.drain.active, pending: gates.soft.drain.pending },
    red_overrun: gates.red_overrun.count, event_counts: countBy(run.events, "type"),
    max_entry_flow_veh_per_h: gates.soft.max_lane_flow.veh_per_h_max,
  };
}

// Run once (and a second time for A2 unless `repeat` is false), evaluate A1 to A6, return the row and the first run.
export async function gateRun(options, { repeat = true } = {}) {
  const first = await runInterchangeV05(options);
  const second = repeat ? await runInterchangeV05(options) : null;
  const gates = evaluateGates({ ...first, repeat_hash: second ? second.hash : undefined }, { through_lane_ids: first.through_lane_ids });
  return { row: gateRow({ ...first, repeat_hash: second?.hash ?? null }, gates), run: first, gates };
}

async function main() {
  const { values } = parseArgs({ options: { out: { type: "string" }, types: { type: "string" }, seeds: { type: "string" }, configs: { type: "string" }, "no-repeat": { type: "boolean" } } });
  if (!values.out) throw new Error("usage: node research/v05/interchange-run.mjs --out rows.json [--types a,b] [--seeds 1,2,3] [--configs rec,rec+entrance] [--no-repeat]");
  const types = values.types ? values.types.split(",") : INTERCHANGE_RUN_TYPES_V05;
  const seeds = (values.seeds ?? "1,2,3").split(",").map(Number);
  const configs = (values.configs ?? "rec").split(",");
  const rows = [];
  for (const config of configs) for (const type of types) for (const seed of seeds) {
    const started = Date.now();
    const { row } = await gateRun({ type, seed, config }, { repeat: !values["no-repeat"] });
    rows.push({ ...row, wall_s: +((Date.now() - started) / 1000).toFixed(1) });
    const g = row.gates;
    console.log(`${config} ${type} seed ${seed}: A1 ${g.A1} A2 ${g.A2} A3 ${g.A3} A4 ${g.A4} A5 ${g.A5} A6 ${g.A6} stalls ${row.stalls.length} completed ${row.completed}/${row.admitted} hash ${row.hash.slice(0, 12)}`);
    writeFileSync(values.out, JSON.stringify(rows, null, 1));
  }
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch(error => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
