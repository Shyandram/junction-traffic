// E4 determinism audit and footprint (AV port P1, Task 9; spec §9 C5 and C7). Writes junction-audit-v1:
//
//   node port/audit.mjs --out <file> [--scenarios id,id] [--repeats N]
//
// For every v0 template, at the first test seed, with B-CAP: 3 JS reruns, 1 native run when JUNCTION_NATIVE_CORE is set
// (recorded as skipped otherwise) and 1 replay from the first rerun's actions.jsonl; per template the frames_sha256 of each run
// and `consistent`. Then the footprint: per template and core, N repeats (default 5) with all output off, each giving p50/p95
// ms per step, the real-time factor and peak RSS, summarised across repeats with studio/lab/stats.mjs summarize().
//
// Every leg runs in its own Node process: physics/native-core.js picks the core when it is imported, and maxRSS is a
// process-lifetime peak. The footprint numbers are measurements on one host (recorded with environment()); they are not
// compared with any other simulator.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { cpus, release, tmpdir, totalmem, type } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { nativeCore as loadedNativeCore } from "../physics/native-core.js";
import { canonicalJson, environment } from "../studio/lab/provenance.mjs";
import { summarize } from "../studio/lab/stats.mjs";
import { PLANNERS, currentEngine } from "./bench.mjs";
import { Episode } from "./episode.mjs";
import { PROTOCOL_VERSION } from "./protocol.mjs";
import { SPLITS, SUITE_VERSION, buildScenario, listScenarios } from "./suite/index.mjs";

const AUDIT_PATH = fileURLToPath(import.meta.url);
export const AUDIT_SCHEMA = "junction-audit-v1";
export const AUDIT_PLANNER = "B-CAP";
export const FIRST_TEST_SEED = SPLITS.test.seeds[0];
export const AUDIT_RERUNS = 3;
export const FOOTPRINT_REPEATS = 5;

const sha256Hex = data => createHash("sha256").update(data).digest("hex");
const loadedCore = () => (loadedNativeCore ? "native" : "js");

// Nearest-rank percentile of a sorted array.
const percentile = (sorted, p) => sorted[Math.max(0, Math.ceil(p * sorted.length) - 1)];

// ---- worker side: one leg in this process ----

// One B-CAP episode to its end. With `timing`, the wall time of each episode.step() call (the planner's act() is outside it).
function runEpisode(scenarioId, seed, { timing = false } = {}) {
  const build = buildScenario(scenarioId, seed);
  const policy = PLANNERS[AUDIT_PLANNER].create({ scenarioId, seed });
  const baselineRssKib = process.resourceUsage().maxRSS;
  const stepNs = [];
  const started = process.hrtime.bigint();
  const episode = new Episode({ build });
  let result = episode.reset();
  while (!episode.ended) {
    const action = policy.act(result.obs);
    const before = timing ? process.hrtime.bigint() : 0n;
    result = episode.step(action);
    if (timing) stepNs.push(Number(process.hrtime.bigint() - before));
  }
  const wallNs = Number(process.hrtime.bigint() - started);
  return { build, episode, stepNs, wallNs, baselineRssKib };
}

function worker(job) {
  const { kind, scenarioId, seed } = job;
  if (kind === "run") {
    const { episode } = runEpisode(scenarioId, seed);
    const record = episode.record();
    if (job.actionsOut) writeFileSync(job.actionsOut, record.actions.map(line => `${canonicalJson(line)}\n`).join(""));
    return { core: loadedCore(), scenario_sha256: record.scenario_sha256, frames_sha256: record.frames_sha256,
      actions_sha256: record.actions_sha256, end_reason: episode.endReason, episode_ticks: episode.tick, world_tick: episode.worldTick };
  }
  if (kind === "replay") {
    const bytes = readFileSync(job.actionsIn);
    const actions = bytes.toString("utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
    return { core: loadedCore(), frames_sha256: Episode.replay(scenarioId, seed, actions, { scenarioSha256: job.scenarioSha256 }),
      actions_file_sha256: sha256Hex(bytes), lines: actions.length };
  }
  if (kind === "footprint") {
    const { build, episode, stepNs, wallNs, baselineRssKib } = runEpisode(scenarioId, seed, { timing: true });
    const sorted = stepNs.map(ns => ns / 1e6).sort((a, b) => a - b);
    const simS = episode.worldTick * build.scenario.manifest.step_ns / 1e9;
    // Linux reports maxRSS in KiB (Node process.resourceUsage()).
    return { core: loadedCore(), steps: sorted.length, world_tick: episode.worldTick, end_reason: episode.endReason,
      step_ms_p50: percentile(sorted, 0.5), step_ms_p95: percentile(sorted, 0.95), wall_ms: wallNs / 1e6,
      real_time_factor: simS / (wallNs / 1e9), peak_rss_mib: process.resourceUsage().maxRSS / 1024,
      baseline_rss_mib: baselineRssKib / 1024 };
  }
  throw new Error(`Unknown audit worker job ${kind}`);
}

// ---- parent side ----

// Runs one leg in a fresh Node process on the named core ("js" clears JUNCTION_NATIVE_CORE).
function leg(job, { core, nativeCore }) {
  const env = { ...process.env, JUNCTION_NATIVE_CORE: core === "native" ? nativeCore : "" };
  const child = spawnSync(process.execPath, [AUDIT_PATH, "--worker", JSON.stringify(job)], { encoding: "utf8", env,
    maxBuffer: 16 * 1024 * 1024 });
  if (child.status !== 0) throw new Error(`audit ${job.kind} leg for ${job.scenarioId} on ${core} failed: ${child.stderr || child.error}`);
  const result = JSON.parse(child.stdout.trim().split("\n").at(-1));
  if (result.core !== core) throw new Error(`audit ${job.kind} leg for ${job.scenarioId} asked for ${core} but ran on ${result.core}`);
  return result;
}

// auditTemplate(scenarioId, { seed, reruns, nativeCore, perturb }) -> the template's audit row. `perturb(actions)` (tests only)
// alters the parsed actions.jsonl before the replay reads it back.
export function auditTemplate(scenarioId, { seed = FIRST_TEST_SEED, reruns = AUDIT_RERUNS, nativeCore = null, perturb = null } = {}) {
  const dir = mkdtempSync(join(tmpdir(), "junction-audit-"));
  try {
    const actionsPath = join(dir, "actions.jsonl");
    const js = [];
    for (let index = 0; index < reruns; index++) {
      js.push(leg({ kind: "run", scenarioId, seed, ...(index === 0 && { actionsOut: actionsPath }) }, { core: "js" }));
    }
    if (perturb) {
      const actions = readFileSync(actionsPath, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
      writeFileSync(actionsPath, perturb(actions).map(line => `${canonicalJson(line)}\n`).join(""));
    }
    // The replay checks the rebuilt scenario against the first leg's scenario_sha256 (Episode.replay throws on a mismatch).
    const replay = leg({ kind: "replay", scenarioId, seed, actionsIn: actionsPath, scenarioSha256: js[0].scenario_sha256 },
      { core: "js" });
    const native = nativeCore ? leg({ kind: "run", scenarioId, seed }, { core: "native", nativeCore })
      : { status: "skipped", reason: "JUNCTION_NATIVE_CORE not set" };
    const [first] = js;
    const same = run => run.scenario_sha256 === first.scenario_sha256 && run.frames_sha256 === first.frames_sha256 &&
      run.actions_sha256 === first.actions_sha256;
    const jsConsistent = js.every(same);
    const replayConsistent = replay.frames_sha256 === first.frames_sha256 && replay.actions_file_sha256 === first.actions_sha256;
    const nativeEqualsJs = nativeCore ? same(native) : null;
    return { scenario_id: scenarioId, seed, planner: AUDIT_PLANNER, js, native, replay, js_reruns_consistent: jsConsistent,
      replay_consistent: replayConsistent, native_equals_js: nativeEqualsJs,
      consistent: jsConsistent && replayConsistent && nativeEqualsJs !== false, ...(perturb && { perturbed: true }) };
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

const FOOTPRINT_FIELDS = ["step_ms_p50", "step_ms_p95", "real_time_factor", "peak_rss_mib"];

// footprintTemplate(scenarioId, { seed, repeats, core, nativeCore }) -> per-repeat values and summarize() of each field.
export function footprintTemplate(scenarioId, { seed = FIRST_TEST_SEED, repeats = FOOTPRINT_REPEATS, core = "js", nativeCore = null } = {}) {
  const runs = [];
  for (let index = 0; index < repeats; index++) runs.push(leg({ kind: "footprint", scenarioId, seed }, { core, nativeCore }));
  const row = { scenario_id: scenarioId, seed, core, steps: runs[0].steps, world_tick: runs[0].world_tick, end_reason: runs[0].end_reason };
  for (const field of FOOTPRINT_FIELDS) row[field] = summarize(runs.map(run => run[field]));
  row.baseline_rss_mib = summarize(runs.map(run => run.baseline_rss_mib));
  row.runs = runs;
  return row;
}

export async function runAudit({ scenarioIds = null, seed = FIRST_TEST_SEED, repeats = FOOTPRINT_REPEATS,
  nativeCore = process.env.JUNCTION_NATIVE_CORE || null, log = () => {} } = {}) {
  const ids = scenarioIds ?? listScenarios().map(row => row.id);
  const engine = await currentEngine();
  const templates = [];
  for (const id of ids) {
    templates.push(auditTemplate(id, { seed, nativeCore }));
    log(`audit ${id}: ${templates.at(-1).consistent ? "consistent" : "INCONSISTENT"}`);
  }
  const cores = nativeCore ? ["js", "native"] : ["js"];
  const footprint = { repeats, output: "off (no files, no logging; frames held in memory as Episode keeps them)",
    definitions: {
      step_ms_p50: "per repeat, the median wall time of one episode.step() call (one 0.1 s tick, planner excluded), ms",
      step_ms_p95: "per repeat, the 95th percentile (nearest rank) of the same, ms",
      real_time_factor: "per repeat, simulated seconds (world ticks incl. the reset pre-roll x step) / wall seconds from " +
        "Episode construction to the episode's end",
      peak_rss_mib: "per repeat, process.resourceUsage().maxRSS of a fresh Node process that ran one episode, MiB; includes " +
        "the Node runtime, the module graph and JIT warm-up (baseline_rss_mib is the same before the episode starts)",
    },
    cores: {} };
  for (const core of cores) {
    footprint.cores[core] = ids.map(id => footprintTemplate(id, { seed, repeats, core, nativeCore }));
    log(`footprint ${core}: done`);
  }
  if (!nativeCore) footprint.cores.native = { status: "skipped", reason: "JUNCTION_NATIVE_CORE not set" };
  const planner = PLANNERS[AUDIT_PLANNER];
  return {
    schema: AUDIT_SCHEMA, generated_at: new Date().toISOString(),
    host: { ...environment(), cpu_count: cpus().length, total_memory_gib: totalmem() / 2 ** 30, os: `${type()} ${release()}` },
    scope_note: "Measurements on this one host and build only. They are not compared with any other simulator.",
    suite_version: SUITE_VERSION, protocol_version: PROTOCOL_VERSION, split: "test", seed,
    planner: { name: planner.name, version: planner.version, sha256: planner.sha256 }, engine,
    summary: { templates: templates.length, consistent: templates.filter(row => row.consistent).length,
      native_compared: templates.filter(row => row.native_equals_js !== null).length,
      native_equals_js: templates.filter(row => row.native_equals_js === true).length,
      all_consistent: templates.every(row => row.consistent) },
    templates, footprint,
  };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    const flag = argv[index], value = argv[index + 1];
    if (!["--out", "--scenarios", "--repeats"].includes(flag)) throw new Error(`Unknown option ${flag}`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    options[flag.slice(2)] = value;
  }
  if (!options.out) throw new Error("--out is required");
  const repeats = options.repeats === undefined ? FOOTPRINT_REPEATS : Number(options.repeats);
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error(`--repeats must be a positive integer, got ${options.repeats}`);
  return { out: resolve(options.out), repeats, scenarioIds: options.scenarios ? options.scenarios.split(",").filter(Boolean) : null };
}

async function main(argv) {
  if (argv[0] === "--worker") {
    process.stdout.write(`${JSON.stringify(worker(JSON.parse(argv[1])))}\n`);
    return 0;
  }
  let options;
  try {
    options = parseArgs(argv);
  } catch (error) {
    process.stderr.write(`${error.message}\nusage: node port/audit.mjs --out <file> [--scenarios id,id] [--repeats N]\n`);
    return 2;
  }
  const audit = await runAudit({ ...options, log: line => process.stderr.write(`${line}\n`) });
  mkdirSync(dirname(options.out), { recursive: true });
  writeFileSync(options.out, `${JSON.stringify(audit, null, 2)}\n`);
  const { summary } = audit;
  process.stdout.write(`${summary.consistent}/${summary.templates} consistent; native = JS on ${summary.native_equals_js}/` +
    `${summary.native_compared} compared; ${options.out}\n`);
  return summary.all_consistent ? 0 : 1;
}

if (process.argv[1] && resolve(process.argv[1]) === AUDIT_PATH) {
  process.exitCode = await main(process.argv.slice(2));
}
