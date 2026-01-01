// v0.5 T2b: probe the eight interchange types v0.4 did not gate (ddi, spui, double_c, basketweave, cloverleaf_cd, stack, turbine, directional_y) on
// the C++ core. Probe only: no rule is added, no constant is chosen, no fixture, demand or geometry is changed. It reports whether the package builds,
// whether the loader accepts it (with the loader's own message and the source line it comes from), the gates A1 to A6 of research/v04/interchange-gates.mjs
// and the failure mechanisms read from the run (stall wait reasons and lanes, contacts, teleports, speed and class violations).
//
//   probeInterchange(type, { switches?, seed = 1, duration_ticks = 6000, missed_exit = "exit-zones", exit_lc = "room+gap", repeat = true, cli?, native_dir? })
//     -> { type, accepted, error, frames, events_by_type, stalls, max_step_m, ...detail }
//   error is null or { stage: "build" | "package" | "loader" | "run", message, exit_code, source }.
//   `switches` is the closed_loop.freeway block; absent, the v0.4 recommended configuration (final gate section 5) is built from `missed_exit` and `exit_lc`:
//   missed_exit_scope "exit-zones", required_room and exit_gap_policy "relative-braking-v1". `weave_priority` is not part of the default: pass it in `switches`.
//   The demand is the committed fixture's. Nothing here is a model value.
import { evaluateGates } from "../v04/interchange-gates.mjs";
import { buildInterchangeScenario, runInterchange } from "../v04/interchange-run.mjs";
import { DEFAULT_NATIVE_DIR, locateLoaderMessage, probeScenario } from "../v04/probe.mjs";

export const PROBE_TYPES = Object.freeze(["ddi", "spui", "double_c", "basketweave", "cloverleaf_cd", "stack", "turbine", "directional_y"]);
export const RECOMMENDED = Object.freeze({ missed_exit: "exit-zones", exit_lc: "room+gap" });

const countBy = (list, key) => { const out = {}; for (const row of list) { const k = row[key] ?? "none"; out[k] = (out[k] ?? 0) + 1; } return out; };
const failure = (base, stage, error, nativeDir) => ({ ...base, accepted: false,
  error: { stage, message: String(error?.message ?? error).split("\n").find(line => line.trim())?.trim() ?? String(error), exit_code: null, source: locateLoaderMessage(String(error?.message ?? error), nativeDir) } });

// Failure mechanisms, one row per gate that does not pass: { gate, mechanism, count, by } read from the evaluated gates.
export function mechanismsOf(gates) {
  const rows = [];
  if (!gates.A1.pass) rows.push({ gate: "A1", mechanism: `exit_code ${gates.A1.exit_code}, end_reason ${gates.A1.end_reason}`, count: 1 });
  if (gates.A2.pass === false) rows.push({ gate: "A2", mechanism: "stream hash differs between two identical runs", count: 1 });
  if (!gates.A3.pass) rows.push({ gate: "A3", mechanism: "contact events", count: gates.A3.contacts, by: countBy(gates.A3.contact_events, "agent_id") });
  if (!gates.A4.pass) rows.push({ gate: "A4", mechanism: "stall over 60 s without an exempt wait reason", count: gates.A4.stalls.length,
    by: { wait_reason: countBy(gates.A4.stalls, "wait_reason"), lane_id: countBy(gates.A4.stalls, "lane_id") } });
  if (!gates.A5.pass) rows.push({ gate: "A5", mechanism: [!gates.A5.conserved && "conservation", gates.A5.teleport_count && "teleport", gates.A5.nonfinite.length && "nonfinite state"].filter(Boolean).join(" + "),
    count: gates.A5.teleport_count + gates.A5.nonfinite.length + (gates.A5.conserved ? 0 : 1) });
  if (!gates.A6.pass) rows.push({ gate: "A6", mechanism: [gates.A6.speed_violation_count && "lane speed cap", gates.A6.class_violation_count && "vehicle class on a lane that forbids it"].filter(Boolean).join(" + "),
    count: gates.A6.speed_violation_count + gates.A6.class_violation_count, by: { speed_lane: countBy(gates.A6.speed_violations, "lane_id"), class_lane: countBy(gates.A6.class_violations, "lane_id") } });
  return rows;
}

export async function probeInterchange(type, options = {}) {
  const { seed = 1, duration_ticks, switches, repeat = true, native_dir = DEFAULT_NATIVE_DIR, cli = options.cli ?? process.env.JUNCTION_CORE_CLI } = options;
  const run = { missed_exit: RECOMMENDED.missed_exit, exit_lc: RECOMMENDED.exit_lc, ...options.run, ...(switches && { switches }) };
  const base = { type, seed, config: { switches: switches ?? null, missed_exit: run.missed_exit, exit_lc: run.exit_lc }, accepted: false, error: null, frames: 0, events_by_type: {}, stalls: [], max_step_m: 0 };
  if (!cli) throw new Error("probeInterchange needs a cli option or JUNCTION_CORE_CLI");
  const common = { type, seed, ...run, ...(duration_ticks !== undefined && { duration_ticks }) };
  let built;
  try { built = buildInterchangeScenario(common); }
  catch (error) { return failure(base, "build", error, native_dir); }
  // The loader's verdict and the event counts: the v0.4 probe on the scenario the runner will also run.
  const probe = await probeScenario(type, built.scenario, { cli, native_dir });
  const out = { ...base, accepted: probe.accepted, error: probe.error, frames: probe.frames ?? 0, events_by_type: probe.events_by_type ?? {}, stalls: probe.stalls ?? [],
    max_step_m: probe.max_step_m ?? 0, writer: probe.writer, writer_note: probe.writer_note, spawned: probe.spawned, completed: probe.completed, end_reason: probe.end_reason };
  if (!probe.accepted) return out;
  const first = await runInterchange({ ...common, cli });
  const second = repeat ? await runInterchange({ ...common, cli }) : { hash: null };
  const gates = evaluateGates({ ...first, repeat_hash: second.hash }, { through_lane_ids: first.through_lane_ids });
  const exempt = gates.A4.exempt;
  return { ...out, hash: first.hash, repeat_hash: second.hash, exit_code: first.exit_code, admitted: first.admitted,
    gates: { A1: gates.A1.pass, A2: gates.A2.pass, A3: gates.A3.pass, A4: gates.A4.pass, A5: gates.A5.pass, A6: gates.A6.pass },
    contacts: gates.A3.contacts, tolerated_touches: gates.A3.tolerated_touches, a4_stalls: gates.A4.stalls.length,
    exempt_stalls: exempt.length, exempt_by_reason: countBy(exempt, "wait_reason"), a5: gates.A5, a6: gates.A6, completion: gates.completion, drain: gates.soft.drain,
    mean_through_speed: gates.soft.mean_through_speed, red_overrun: gates.red_overrun, missed_exit_events: first.events.filter(event => event.type === "missed_exit").length,
    stall_detail: gates.A4.stalls.slice(0, 20), mechanisms: mechanismsOf(gates) };
}

// CLI, one type and seed per call (run it under thermal-run, one at a time):
//   node research/v05/interchange-probe.mjs --type ddi [--seed 1] [--variant rec|weave|base] [--out row.json]
// rec = the v0.4 recommended configuration (exit-zones, room + gap); weave = rec plus weave_priority; base = no continuation, no exit lane-change rules.
export const VARIANTS = Object.freeze({
  rec: {},
  weave: { switches: { version: "g12-v1", weave_priority: true }, repeat: false },
  base: { run: { missed_exit: false, exit_lc: "off" }, repeat: false },
});

async function main() {
  const { parseArgs } = await import("node:util");
  const { writeFileSync } = await import("node:fs");
  const { values } = parseArgs({ options: { type: { type: "string" }, seed: { type: "string" }, variant: { type: "string" }, out: { type: "string" } } });
  if (!values.type || !PROBE_TYPES.includes(values.type)) throw new Error(`usage: --type <${PROBE_TYPES.join("|")}> [--seed N] [--variant ${Object.keys(VARIANTS).join("|")}] [--out file]`);
  const variant = VARIANTS[values.variant ?? "rec"];
  if (!variant) throw new Error(`unknown variant ${values.variant}`);
  const row = await probeInterchange(values.type, { seed: Number(values.seed ?? 1), ...variant });
  if (values.out) writeFileSync(values.out, JSON.stringify(row, null, 1));
  console.log(JSON.stringify({ type: row.type, seed: row.seed, accepted: row.accepted, error: row.error, gates: row.gates ?? null, completed: row.completion?.completed ?? null, admitted: row.admitted ?? null,
    a4_stalls: row.a4_stalls ?? null, contacts: row.contacts ?? null, hash: row.hash?.slice(0, 12) ?? null, mechanisms: row.mechanisms ?? [] }));
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) {
  main().catch(error => { console.error(error.stack ?? error.message); process.exitCode = 1; });
}
