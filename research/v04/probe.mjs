// v0.4 Task 3: probe a scenario on the C++ core. Writes the scenario as a package, runs junction_core_cli, reads the JSONL
// protocol-1 stream and reports: was the package accepted, how many agents completed, which events fired, stalls and the
// largest per-tick step. It adds no model value and changes nothing in the core; it only reports.
//
// probeScenario(name, scenario, options) -> {
//   name, accepted, error, writer, frames, last_tick, duration_ticks, end_reason,
//   events_by_type, spawned, completed, despawn_by_reason, by_type, active_at_end, pending_at_end,
//   contacts, tolerated_touches, missed_exits, lane_changes, stalls, max_step_m, max_step_agent, lanes_by_agent }
//   error is null, or { stage: 'package' | 'loader' | 'run', message, exit_code, source }.
//     source is the "file:line" of the string literal in native/core/world that the message comes from, or null.
//   writer is "writeCorridorPackage", or "direct" with writer_note when the JS engine's reset rejected the scenario (the
//     package is then written with the same layout, without the JS reset; the C++ loader is the judge).
//   stalls are agents below `still_mps` for more than `stall_s` of consecutive time.
// Options (all are probe thresholds, not model values; the plan's constants register lists them):
//   cli (default JUNCTION_CORE_CLI), stall_s (60), still_mps (0.1), teleport_m (5), track_agents (ids whose lane history is kept),
//   keep_dir (write the package here and keep it), native_dir (where to look up loader messages).
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, readdirSync, rmSync } from "node:fs";
import { mkdir, rename, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

const HERE = fileURLToPath(new URL(".", import.meta.url));
export const DEFAULT_NATIVE_DIR = join(HERE, "..", "..", "native", "core", "world");

// Same sidecar list and layout as research/corridor-package.mjs (kept in step by hand: that file is frozen).
const SIDECARS = [
  ["signals", "signalIntervals"], ["signal_faults", "signalFaults"], ["closures", "closures"], ["parking", "parking"],
  ["pedestrians", "pedestrians"], ["weather", "weather"], ["range_sensors", "range_sensors"],
  ["driver_visibility", "driver_visibility"], ["driver_response", "driver_response"], ["emergency_response", "emergency_response"]
];

async function writeDirect(scenario, directory) {
  const closedLoop = { ...scenario.manifest.closed_loop, demand: "arrivals.json" };
  const manifest = { ...scenario.manifest, map: "map.json", closed_loop: closedLoop };
  const documents = [["map.json", scenario.map], ["arrivals.json", scenario.arrivals]];
  for (const [key, property] of SIDECARS) {
    const value = key === "signals" ? scenario.signalCycles ?? scenario[property] : scenario[property];
    if (value === undefined) delete closedLoop[key];
    else { closedLoop[key] = `${key}.json`; documents.push([`${key}.json`, value]); }
  }
  await mkdir(directory);
  for (const [filename, value] of documents) await writeFile(join(directory, filename), `${JSON.stringify(value, null, 2)}\n`);
  const draft = join(directory, ".manifest.json.tmp");
  await writeFile(draft, `${JSON.stringify(manifest, null, 2)}\n`);
  await rename(draft, join(directory, "manifest.json"));
}

export async function writeProbePackage(scenario, directory) {
  try {
    const { writeCorridorPackage } = await import("../corridor-package.mjs");
    await writeCorridorPackage(scenario, directory);
    return { writer: "writeCorridorPackage", writer_note: null };
  } catch (error) {
    if (existsSync(directory)) {
      // writeCorridorPackage cleans up after a failed write; a leftover directory means the failure was not the reset.
      if (readdirSync(directory).length) throw error;
      rmSync(directory, { recursive: true, force: true });
    }
    await writeDirect(scenario, directory);
    return { writer: "direct", writer_note: error.message };
  }
}

// "file:line" of the string literal in native/core/world/*.cpp (or the files named by exts) that a message was built from. A message
// may carry run-time ids, so the whole message, its prefixes up to each ": " and runs of whole words are tried in that order.
export function locateLoaderMessage(message, nativeDir = DEFAULT_NATIVE_DIR, { exts = [".cpp", ".h"], label = "native/core/world" } = {}) {
  if (!message || !existsSync(nativeDir)) return null;
  // Candidates: the message, its prefixes up to each ": ", then runs of whole words (longest first), because a message may carry
  // run-time ids in the middle.
  const candidates = [];
  let text = message.trim();
  while (text.length >= 12) {
    candidates.push(text);
    const cut = text.lastIndexOf(": ");
    if (cut < 0) break;
    text = text.slice(0, cut + 2).trimEnd().replace(/:$/, "");
  }
  const words = message.trim().split(/\s+/);
  const runs = [];
  for (let i = 0; i < words.length; i += 1) for (let j = i + 2; j <= words.length; j += 1) runs.push(words.slice(i, j).join(" "));
  runs.sort((a, b) => b.length - a.length);
  for (const run of runs) if (run.length >= 10 && !/\d/.test(run)) candidates.push(run);
  const files = readdirSync(nativeDir).filter(f => exts.some(e => f.endsWith(e))).sort();
  const sources = files.map(file => [file, readFileSync(join(nativeDir, file), "utf8").split("\n")]);
  for (const candidate of candidates) {
    for (const [file, lines] of sources) {
      const at = lines.findIndex(line => line.includes(candidate));
      if (at >= 0) return `${label}/${file}:${at + 1}`;
    }
  }
  return null;
}

const norm = v => Math.hypot(v[0], v[1], v[2] ?? 0);
const bump = (map, key, by = 1) => { map[key] = (map[key] ?? 0) + by; };

export async function runStream(dir, cli, { stall_s = 60, still_mps = 0.1, teleport_m = 5, track_agents = [] } = {}) {
  const child = spawn(cli, [dir], { stdio: ["ignore", "pipe", "pipe"] });
  let stderr = "";
  child.stderr.on("data", chunk => { if (stderr.length < 2000) stderr += chunk; });
  const closed = new Promise(done => child.on("close", code => done(code)));
  const lines = createInterface({ input: child.stdout, crlfDelay: Infinity });

  const out = {
    frames: 0, last_tick: 0, duration_ticks: null, end_reason: null, step_s: null,
    events_by_type: {}, spawned: 0, completed: 0, despawn_by_reason: {}, by_type: {},
    active_at_end: 0, pending_at_end: null, contacts: 0, tolerated_touches: 0, missed_exits: 0, lane_changes: 0,
    stalls: [], max_step_m: 0, max_step_agent: null, teleports: [], lanes_by_agent: {}
  };
  const typeOf = new Map();
  const state = new Map(); // id -> { pos, still_from, lane_id, wait_reason }
  const tracked = new Set(track_agents);
  const type = id => out.by_type[typeOf.get(id) ?? "unknown"] ??= { spawned: 0, completed: 0, despawned_other: 0, active_at_end: 0, stalled: 0 };
  const closeStall = (id, s, tick, open) => {
    const ticks = tick - s.still_from;
    if (ticks * out.step_s > stall_s) {
      out.stalls.push({ agent_id: id, type: typeOf.get(id) ?? null, lane_id: s.lane_id, from_tick: s.still_from, ticks, seconds: +(ticks * out.step_s).toFixed(1), wait_reason: s.wait_reason ?? null, open_at_end: open });
      type(id).stalled += 1;
    }
  };
  let started = false;
  for await (const text of lines) {
    if (!text) continue;
    const row = JSON.parse(text);
    if (row.type === "scene") {
      started = true;
      out.duration_ticks = row.manifest.duration_ticks;
      out.step_s = row.manifest.step_ns / 1e9;
      continue;
    }
    if (row.type !== "frame") continue;
    const { observation, events } = row;
    const tick = observation.tick;
    out.frames += 1; out.last_tick = tick;
    for (const e of events) {
      bump(out.events_by_type, e.type);
      if (e.type === "spawn") { typeOf.set(e.agent_id, e.agent_type); out.spawned += 1; type(e.agent_id).spawned += 1; }
      else if (e.type === "despawn") {
        bump(out.despawn_by_reason, e.reason);
        if (e.reason === "route_completed") { out.completed += 1; type(e.agent_id).completed += 1; } else type(e.agent_id).despawned_other += 1;
        const s = state.get(e.agent_id);
        if (s?.still_from !== null && s) closeStall(e.agent_id, s, tick, false);
        state.delete(e.agent_id);
      } else if (e.type === "contact") out.contacts += 1;
      else if (e.type === "tolerated_touch") out.tolerated_touches += 1;
      else if (e.type === "missed_exit") out.missed_exits += 1;
      else if (e.type === "lane_change_end") out.lane_changes += 1;
    }
    for (const a of observation.agents) {
      if (!typeOf.has(a.id)) typeOf.set(a.id, a.type);
      let s = state.get(a.id);
      if (!s) { s = { pos: null, still_from: null, lane_id: null, wait_reason: null }; state.set(a.id, s); }
      if (s.pos) {
        const step = Math.hypot(a.position_m[0] - s.pos[0], a.position_m[1] - s.pos[1], (a.position_m[2] ?? 0) - (s.pos[2] ?? 0));
        if (step > out.max_step_m) { out.max_step_m = step; out.max_step_agent = { id: a.id, tick, lane_id: a.lane_id }; }
        if (step > teleport_m) out.teleports.push({ agent_id: a.id, tick, step_m: +step.toFixed(2) });
      }
      s.pos = a.position_m;
      const speed = norm(a.velocity_mps);
      if (speed < still_mps) { if (s.still_from === null) { s.still_from = tick; s.wait_reason = null; } if (a.wait_reason) s.wait_reason = a.wait_reason; s.lane_id = a.lane_id; }
      else if (s.still_from !== null) { closeStall(a.id, s, tick, false); s.still_from = null; }
      if (tracked.has(a.id) || typeOf.get(a.id) !== "car") {
        const history = out.lanes_by_agent[a.id] ??= [];
        if (history.at(-1) !== a.lane_id) history.push(a.lane_id);
      }
    }
    out.active_at_end = observation.agents.length;
    out.pending_at_end = observation.pending ?? null;
    if (row.done) out.end_reason = row.end_reason;
  }
  const code = await closed;
  for (const [id, s] of state) {
    if (s.still_from !== null) closeStall(id, s, out.last_tick + 1, true);
    type(id).active_at_end += 1;
  }
  out.stalls.sort((a, b) => a.from_tick - b.from_tick || a.agent_id.localeCompare(b.agent_id));
  out.max_step_m = +out.max_step_m.toFixed(3);
  return { code, stderr: stderr.trim(), started, out };
}

export async function probeScenario(name, scenario, options = {}) {
  const cli = options.cli ?? process.env.JUNCTION_CORE_CLI;
  if (!cli) throw new Error("probeScenario needs a cli option or JUNCTION_CORE_CLI");
  const nativeDir = options.native_dir ?? DEFAULT_NATIVE_DIR;
  const root = options.keep_dir ? null : mkdtempSync(join(tmpdir(), "v04-probe-"));
  const dir = options.keep_dir ? resolve(options.keep_dir) : join(root, "pkg");
  const base = { name, accepted: false, error: null, writer: null, writer_note: null };
  try {
    try { Object.assign(base, await writeProbePackage(scenario, dir)); }
    catch (error) { return { ...base, error: { stage: "package", message: error.message, exit_code: null, source: null } }; }
    const { code, stderr, started, out } = await runStream(dir, cli, options);
    if (code !== 0 || !started) {
      const message = (stderr.split("\n").find(line => line.trim()) ?? `exit ${code}`).trim();
      const stage = started || out.frames > 0 ? "run" : "loader";
      return { ...base, ...out, error: { stage, message, exit_code: code, source: locateLoaderMessage(message, nativeDir) } };
    }
    return { ...base, ...out, accepted: true };
  } finally { if (root) rmSync(root, { recursive: true, force: true }); }
}
