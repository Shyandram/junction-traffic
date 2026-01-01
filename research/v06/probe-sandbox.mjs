// v0.6 T3 probe: runs each offered sandbox scenario through the C++ core and records what the core accepts, rejects and does.
//   JUNCTION_CORE_CLI=... node research/v06/probe-sandbox.mjs [--json out.json] [--skip-sweep]
// The crash scene (it has a script) runs through a session, the others through the CLI. Runs are sequential, one process at a time. Seeds 1 to 3 (K-13), 600 s (K-14), stall window 300 s (K-12). Prints Markdown tables.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { createInterface } from "node:readline";

import { COMMON_SETTINGS, SCENARIOS } from "../../studio/sandbox/scenarios.js";
import { CAPABILITY, OFFERED_SCENARIOS, sandboxPackage } from "../../studio/builder/sandbox-package.mjs";
import { createSandboxPackages, openSandboxSession } from "../../studio/builder/sandbox-open.mjs";
import { createSessionManager } from "../../studio/core-session.mjs";

const SEEDS = [1, 2, 3]; // K-13
const DURATION_S = 600; // K-14
const STALL_S = 300; // K-12
const STEP_S = 0.1;
const { values: args } = parseArgs({ options: { json: { type: "string" }, "skip-sweep": { type: "boolean" } } });
const CLI = process.env.JUNCTION_CORE_CLI;
if (!CLI) { console.error("JUNCTION_CORE_CLI is not set"); process.exit(2); }
const work = mkdtempSync(join(tmpdir(), "v06-probe-"));
process.on("exit", () => rmSync(work, { recursive: true, force: true }));

function writeDir(files, name) {
  const dir = join(work, name);
  rmSync(dir, { recursive: true, force: true });
  mkdirSync(dir, { recursive: true });
  for (const [file, text] of Object.entries(files)) writeFileSync(join(dir, file), text);
  return dir;
}

// One core run; streams the frames and keeps counts only.
function runCore(dir) {
  return new Promise(resolve => {
    const started = Date.now();
    const child = spawn(CLI, [dir], { stdio: ["ignore", "pipe", "pipe"] });
    const hash = createHash("sha256");
    const events = {};
    const reasons = {};
    const completions = [];
    const contacts = [];
    let stderr = "";
    let last = null;
    let frames = 0;
    child.stderr.on("data", chunk => { stderr += chunk; });
    child.stdout.on("data", chunk => hash.update(chunk));
    const lines = createInterface({ input: child.stdout });
    lines.on("line", line => {
      const row = JSON.parse(line);
      if (row.type !== "frame") return;
      frames += 1;
      last = row;
      for (const event of row.events ?? []) {
        events[event.type] = (events[event.type] ?? 0) + 1;
        if (event.type === "contact") contacts.push(`${event.kind} ${event.agent_ids.join("+")} @${row.observation.tick}`);
        if (event.type === "despawn" && event.agent_type !== "pedestrian") completions.push(row.observation.tick);
        if (event.type === "despawn") reasons[event.reason] = (reasons[event.reason] ?? 0) + 1;
      }
    });
    child.on("close", code => resolve({ code, stderr: stderr.trim().slice(0, 300), stdout_sha256: hash.digest("hex"), events, contacts, reasons, completions, frames,
      end_reason: last?.end_reason ?? null, pending: last?.observation?.pending ?? null, active: last?.observation?.agents?.length ?? null, seconds: (Date.now() - started) / 1000 }));
  });
}

// A scene with a script (the crash scene) only runs through a session: the session sends the script's actions. Same record as runCore.
async function runSession(scenarioId, settings) {
  const started = Date.now();
  const packages = createSandboxPackages({ parentDir: work });
  const manager = createSessionManager({ coreCli: CLI });
  const opened = await openSandboxSession({ scenarioId, settings, durationS: DURATION_S }, { manager, packages });
  const hash = createHash("sha256");
  const events = {};
  const contacts = [];
  const reasons = {};
  const completions = [];
  let last = null;
  let frames = 0;
  for (let done = false; !done;) {
    const reply = await manager.step(opened.id, { ticks: 10 });
    done = reply.done;
    for (const row of reply.frames) {
      hash.update(JSON.stringify(row));
      frames += 1;
      last = row;
      for (const event of row.events ?? []) {
        events[event.type] = (events[event.type] ?? 0) + 1;
        if (event.type === "contact") contacts.push(`${event.kind} ${event.agent_ids.join("+")} @${row.observation.tick}`);
        if (event.type === "despawn" && event.agent_type !== "pedestrian") completions.push(row.observation.tick);
        if (event.type === "despawn") reasons[event.reason] = (reasons[event.reason] ?? 0) + 1;
      }
    }
  }
  await manager.close(opened.id).catch(() => {});
  await manager.dispose();
  await packages.dispose();
  return { code: 0, stderr: "", stdout_sha256: hash.digest("hex"), events, contacts, reasons, completions, frames, end_reason: last?.end_reason ?? null,
    pending: last?.observation?.pending ?? null, active: last?.observation?.agents?.length ?? null, seconds: (Date.now() - started) / 1000 };
}

function stallOf(completions, durationTicks) {
  const marks = [0, ...completions, durationTicks];
  let longest = 0;
  for (let i = 1; i < marks.length; i++) longest = Math.max(longest, marks[i] - marks[i - 1]);
  return { longest_gap_s: longest * STEP_S, stalled: longest * STEP_S >= STALL_S };
}

const out = { cli: CLI, runs: [], sweep: [], matrix: [] };

// 1. The 600 s runs.
const CASES = [
  ...OFFERED_SCENARIOS.map(id => ({ label: `${id} (defaults)`, scenarioId: id, settings: {} })),
  { label: "junction heavyShare 0.3, lanesPerApproach 2", scenarioId: "junction", settings: { heavyShare: 0.3, lanesPerApproach: 2 } },
  { label: "junction lanesPerApproach 3 with left-turn lane", scenarioId: "junction", settings: { lanesPerApproach: 3, leftTurnLane: "on" } },
  { label: "junction weather rain, onset", scenarioId: "junction", settings: { weather: "rain", weatherChange: "onset" } },
  { label: "obstacle truckStay 60", scenarioId: "obstacle", settings: { truckStay: 60 } },
];
for (const item of CASES) {
  for (const seed of SEEDS) {
    const built = sandboxPackage({ scenarioId: item.scenarioId, settings: { ...item.settings, seed }, durationS: DURATION_S });
    const dir = writeDir(built.files, `${item.scenarioId}-${seed}`);
    const scripted = built.scripts.length > 0;
    const execute = () => (scripted ? runSession(item.scenarioId, { ...item.settings, seed }) : runCore(dir));
    const result = await execute();
    const record = { ...item, seed, manifest_sha256: built.manifest_sha256, arrivals: JSON.parse(built.files["arrivals.json"]).length, ...result, completions: undefined,
      completed_vehicles: result.completions.length, ...stallOf(result.completions, DURATION_S / STEP_S) };
    if (seed === 1 && result.code === 0) {
      const again = await execute();
      record.rerun_identical = again.stdout_sha256 === result.stdout_sha256;
    }
    out.runs.push(record);
  }
}

// 2. Load sweep: every declared setting at its lowest, default and highest value (every option of a select), one at a time, 10 s.
if (!args["skip-sweep"]) {
  for (const scenario of SCENARIOS) {
    for (const field of [...COMMON_SETTINGS, ...scenario.settings]) {
      if (field.key === "seed") continue;
      const defaults = { ...Object.fromEntries([...COMMON_SETTINGS, ...scenario.settings].map(item => [item.key, item.default])), ...(scenario.defaults ?? {}) };
      const values = field.type === "select" ? field.options.map(([value]) => value) : [...new Set([field.min, defaults[field.key], field.max])];
      for (const value of values) {
        const built = sandboxPackage({ scenarioId: scenario.id, settings: { [field.key]: value }, durationS: 10 });
        const run = spawnSync(CLI, [writeDir(built.files, "sweep")], { encoding: "utf8", maxBuffer: 1 << 28 });
        const listed = built.unmapped.find(row => row.key === field.key);
        out.sweep.push({ scenario: scenario.id, key: field.key, value, accepted: run.status === 0, reason: run.status === 0 ? "" : run.stderr.trim().slice(0, 300), listed: listed?.level ?? null });
      }
    }
  }
}

// 3. Matrix: scenario x setting -> core field, with the rows an alternative value would add.
for (const scenario of SCENARIOS) {
  const base = sandboxPackage({ scenarioId: scenario.id, durationS: 10 });
  for (const field of [...COMMON_SETTINGS, ...scenario.settings]) {
    const entry = CAPABILITY[field.key];
    const defaultRow = base.unmapped.find(row => row.key === field.key);
    out.matrix.push({ scenario: scenario.id, key: field.key, label: field.label, status: entry.status, core: entry.core, evidence: entry.evidence,
      at_default: defaultRow ? `${defaultRow.level}: ${defaultRow.reason}` : "mapped",
      listed_values: out.sweep.filter(row => row.scenario === scenario.id && row.key === field.key && row.listed).map(row => `${JSON.stringify(row.value)} → ${row.listed}`).join(", ") });
  }
}

if (args.json) writeFileSync(args.json, `${JSON.stringify(out, null, 1)}\n`);

const cell = value => String(value ?? "").replaceAll("|", "\\|");
const table = (head, rows) => [`| ${head.join(" | ")} |`, `| ${head.map(() => "---").join(" | ")} |`, ...rows.map(row => `| ${row.map(cell).join(" | ")} |`)].join("\n");
console.log("## Runs\n");
console.log(table(["case", "seed", "core exit", "arrivals", "completed vehicles", "pending at end", "longest gap without a completion (s)", "stall >= 300 s", "rerun identical", "contacts", "events"],
  out.runs.map(run => [run.label, run.seed, run.code === 0 ? "0 (accepted)" : `${run.code}: ${run.stderr}`, run.arrivals, run.completed_vehicles,
    run.pending ? Object.entries(run.pending).map(([key, value]) => `${key} ${value}`).join(", ") : "", run.longest_gap_s, run.stalled ? "yes" : "no", run.rerun_identical ?? "", run.contacts.slice(0, 3).join("; "),
    Object.entries(run.events).filter(([type]) => !["spawn", "despawn", "arrival_requested", "pedestrian_requested", "lane_enter", "movement_enter", "signal_pass"].includes(type)).map(([type, count]) => `${type} ${count}`).join(", ")])));
console.log("\n## Load sweep\n");
const rejected = out.sweep.filter(row => !row.accepted);
console.log(`${out.sweep.length} one-setting packages loaded for 10 s; ${rejected.length} rejected.\n`);
if (rejected.length) console.log(table(["scenario", "setting", "value", "core error"], rejected.map(row => [row.scenario, row.key, JSON.stringify(row.value), row.reason])));
console.log("\n## Matrix\n");
console.log(table(["scenario", "setting", "status", "core field", "values that add an unmapped row (level)", "the row at the default value"],
  out.matrix.map(row => [row.scenario, row.key, row.status, row.core, row.listed_values || "none", row.at_default])));
