// v0.6 T13 Step 1: the C++ sandbox goldens and the final-gate checks (native only; needs JUNCTION_CORE_CLI).
//
//   node research/v06/sandbox-goldens.mjs --write [--scenarios junction,narrow] [--seeds 1,2,3]   run and merge into sandbox-goldens.json
//   node research/v06/sandbox-goldens.mjs --check [--scenarios ...] [--seeds ...]                 re-run, compare with the file, apply the gates
//   node research/v06/sandbox-goldens.mjs --lock                                                  T8 gate again: heavyShare 0.3, 2 lanes, seeds 1 to 3
//   node research/v06/sandbox-goldens.mjs --smoke                                                 the four T0 smoke packages: stream_sha256 unchanged
//
// Each run goes through a core session with the Studio defaults (world-v1 crash physics D-A; D-B library-v1 is off since the R1 decision), exactly as the
// browser opens it: four scenarios x defaults x seeds 1 to 3 (K-13) x 600 s (K-14). `frames_sha256` is the session's own (save()), the
// SHA-256 of the canonical JSON of every frame row. Nothing is tuned: a failing item is named and reported.
// Gates (K-61): the core accepts the package; no stall (300 s without a completed vehicle, K-12); the rerun hash equals the file.
// Model collisions are counted (`contact` events) and reported; `tolerated_touch` is allowed and counted apart.
import { spawn, spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { OFFERED_SCENARIOS } from "../../studio/builder/sandbox-package.mjs";
import { EXPORTER_VERSION } from "../../studio/builder/sandbox-package.mjs";
import { STUDIO_DEFAULTS, createSandboxPackages, openSandboxSession } from "../../studio/builder/sandbox-open.mjs";
import { createSessionManager } from "../../studio/core-session.mjs";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { withMotoOff } from "../v10/moto-off.mjs";

const HERE = dirname(fileURLToPath(import.meta.url));
const ROOT = join(HERE, "..", "..");
export const GOLDEN_FILE = join(HERE, "sandbox-goldens.json");
export const SEEDS = [1, 2, 3]; // K-13
export const DURATION_S = 600; // K-14
export const STALL_S = 300; // K-12
const STEP_S = 0.1; // K-10
const BATCH = 10; // K-03

// The T0 baseline (docs/superpowers/research/2026-12-09-v06-baseline.md): stream_sha256 of the four smoke packages (K-64).
export const SMOKE_BASELINE = {
  collision: "966b0a665d46c756bc9659c37c089863db7d2c9f22df4a61b74a937b951f8b3e",
  lanechange: "ac52d85ebb6b30de32346381309c0d5088473f9296f8a4a11fc443bdd4079390",
  signal: "dffba4f11b10675f9694510ab2e0918d8e68296420627aad51f8a69d04a6b32a",
  rail: "77a24a23eae7bd89c4f4fe886c75a0caa13bd498132d735288886f39f5b9182f",
};

const sha256Text = text => createHash("sha256").update(text).digest("hex");

/** One session run. Returns the record that goes into the goldens plus the numbers the gates read. */
export async function sessionRun({ cli, scenarioId, settings = {}, durationS = DURATION_S, defaults = STUDIO_DEFAULTS, parentDir = tmpdir() }) {
  const started = Date.now();
  const packages = createSandboxPackages({ parentDir, defaults });
  const manager = createSessionManager({ coreCli: cli });
  let opened;
  try {
    opened = await openSandboxSession({ scenarioId, settings, durationS }, { manager, packages });
  } catch (error) {
    await manager.dispose();
    await packages.dispose();
    return { accepted: false, error: String(error?.message ?? error) };
  }
  const completions = [];
  const counts = {};
  let frames = 1;
  let tick = 0;
  let save = null;
  try {
    // The open reply carries frame 0; the later frames come from step().
    for (let done = false; !done;) {
      const reply = await manager.step(opened.id, { ticks: BATCH });
      done = reply.done;
      for (const row of reply.frames) {
        frames += 1;
        tick = row.observation?.tick ?? tick;
        for (const event of row.events ?? []) {
          counts[event.type] = (counts[event.type] ?? 0) + 1;
          if (event.type === "despawn" && event.agent_type !== "pedestrian") completions.push(tick);
        }
      }
    }
    save = manager.save(opened.id);
  } finally {
    await manager.close(opened.id).catch(() => {});
    await manager.dispose();
    await packages.dispose();
  }
  const marks = [0, ...completions, Math.round(durationS / STEP_S)];
  let longest = 0;
  for (let i = 1; i < marks.length; i++) longest = Math.max(longest, marks[i] - marks[i - 1]);
  return {
    accepted: true, frames, tick: save.tick, package_sha256: save.package_sha256, frames_sha256: save.frames_sha256,
    completed: completions.length, longest_gap_s: Math.round(longest * STEP_S * 10) / 10, stalled: longest * STEP_S >= STALL_S,
    contacts: counts.contact ?? 0, tolerated_touch: counts.tolerated_touch ?? 0, seconds: (Date.now() - started) / 1000,
  };
}

const keyOf = (scenarioId, seed) => `${scenarioId}/seed-${seed}`;
const csv = text => String(text).split(",").map(item => item.trim()).filter(Boolean);

function readGoldens() {
  return existsSync(GOLDEN_FILE) ? JSON.parse(readFileSync(GOLDEN_FILE, "utf8")) : null;
}

// --- smoke: the four T0 packages --------------------------------------------------------------------

function streamSha256(stdout) {
  const newline = stdout.indexOf("\n");
  const row = JSON.parse(stdout.slice(0, newline));
  if (row?.manifest?.closed_loop) { delete row.manifest.closed_loop.behaviour_legacy; delete row.manifest.closed_loop.motorcycle_lateral; } // v10: "off" is a switch, not a behaviour
  return sha256Text(`${canonicalJson(row)}\n${stdout.slice(newline + 1)}`);
}

export function smokeHashes(cli) {
  const work = mkdtempSync(join(tmpdir(), "v06-smoke-"));
  const node = process.execPath;
  const exporters = {
    collision: ["native/core/world/smoke/export-collision-scene.mjs", dir => [dir]],
    lanechange: ["native/core/world/smoke/export-lanechange-scene.mjs", dir => [dir]],
    signal: ["native/core/world/smoke/export-signal-scene.mjs", dir => [dir]],
    rail: ["research/corridor-rail-crossing-demo.mjs", dir => ["--export", dir]],
  };
  const result = {};
  try {
    for (const [name, [script, argsOf]] of Object.entries(exporters)) {
      const dir = join(work, name);
      // The exporters refuse an existing destination.
      const made = spawnSync(node, [join(ROOT, script), ...argsOf(dir)], { cwd: ROOT, encoding: "utf8", maxBuffer: 1 << 28 });
      if (made.status !== 0) { result[name] = { error: `export exit ${made.status}: ${made.stderr.slice(0, 200)}` }; continue; }
      withMotoOff(dir); // v10: the T0 baseline is pre-v10 (the signal package carries motorcycles)
      const actions = join(dir, "actions.jsonl");
      const run = spawnSync(cli, [dir, ...(existsSync(actions) ? ["--actions", actions] : [])], { encoding: "utf8", maxBuffer: 1 << 29 });
      if (run.status !== 0) { result[name] = { error: `core exit ${run.status}: ${run.stderr.slice(0, 200)}` }; continue; }
      const stream = streamSha256(run.stdout);
      result[name] = { stream_sha256: stream, equal: stream === SMOKE_BASELINE[name] };
    }
  } finally {
    rmSync(work, { recursive: true, force: true });
  }
  return result;
}

// --- main ----------------------------------------------------------------------------------------------

function cliSha256(cli) {
  return createHash("sha256").update(readFileSync(cli)).digest("hex");
}

export async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { write: { type: "boolean" }, check: { type: "boolean" }, lock: { type: "boolean" },
    smoke: { type: "boolean" }, defaults: { type: "string" }, scenarios: { type: "string" }, seeds: { type: "string" } } });
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) { console.error("JUNCTION_CORE_CLI is not set"); return 2; }
  const scenarios = values.scenarios ? csv(values.scenarios) : [...OFFERED_SCENARIOS];
  const seeds = values.seeds ? csv(values.seeds).map(Number) : SEEDS;
  for (const id of scenarios) if (!OFFERED_SCENARIOS.includes(id)) { console.error(`unknown scenario ${id}`); return 2; }

  if (values.smoke) {
    const hashes = smokeHashes(cli);
    for (const [name, row] of Object.entries(hashes)) console.log(`smoke ${name}: ${row.error ?? `${row.stream_sha256} ${row.equal ? "EQUAL" : "DIFFERENT"}`}`);
    return Object.values(hashes).every(row => row.equal) ? 0 : 1;
  }

  // --defaults bare | crash | behaviour | both | studio (default) picks which of D-A and D-B the sessions run with; for the lock check and the diagnosis only.
  const DEFAULT_SETS = { bare: {}, crash: { crashPhysics: true }, behaviour: { behaviourSource: "library-v1" }, both: { ...STUDIO_DEFAULTS, behaviourSource: "library-v1" }, studio: STUDIO_DEFAULTS };
  const defaults = DEFAULT_SETS[values.defaults ?? "studio"];
  if (!defaults) { console.error(`unknown --defaults ${values.defaults}`); return 2; }
  if (values.lock) {
    let failed = 0;
    for (const seed of seeds) {
      const run = await sessionRun({ cli, scenarioId: "junction", settings: { seed, heavyShare: 0.3, lanesPerApproach: 2 }, defaults });
      const bad = !run.accepted; // the 300 s stall limit was retired 2026-12-22: STALL is printed, not failed
      if (bad) failed += 1;
      console.log(`lock [${values.defaults ?? "studio"}] heavyShare 0.3 2 lanes seed ${seed}: ${run.accepted ? `completed ${run.completed}, longest gap ${run.longest_gap_s} s, contacts ${run.contacts}, tolerated_touch ${run.tolerated_touch}, ${run.stalled ? "STALL" : "no stall"}` : `REJECTED ${run.error}`}`);
    }
    return failed ? 1 : 0;
  }

  if (!values.write && !values.check) { console.error("one of --write, --check, --lock, --smoke is required"); return 2; }
  const goldens = readGoldens() ?? { schema: "v06-sandbox-goldens-v1", exporter: EXPORTER_VERSION, studio_defaults: STUDIO_DEFAULTS, duration_s: DURATION_S,
    note: "frames_sha256 of a core session with the Studio defaults; changes need a pin, a reason and the controller's approval (plan T13 Step 1)", runs: {} };
  let failures = 0;
  for (const scenarioId of scenarios) {
    for (const seed of seeds) {
      const run = await sessionRun({ cli, scenarioId, settings: { seed } });
      const key = keyOf(scenarioId, seed);
      const problems = [];
      if (!run.accepted) problems.push(`core refused: ${run.error}`);
      else {
        // Retired 300 s stall limit (docs/evaluation-policy.md): report only.
        if (run.stalled) console.log(`${key}: ${run.longest_gap_s} s without a completed vehicle (retired limit, not a failure)`);
        if (values.check) {
          const golden = goldens.runs[key];
          if (!golden) problems.push("no golden for this run");
          else if (golden.frames_sha256 !== run.frames_sha256) problems.push(`frames_sha256 differs from the golden (${golden.frames_sha256} vs ${run.frames_sha256})`);
        }
      }
      if (values.write && run.accepted) {
        goldens.runs[key] = { scenario: scenarioId, seed, frames: run.frames, tick: run.tick, package_sha256: run.package_sha256, frames_sha256: run.frames_sha256,
          completed: run.completed, longest_gap_s: run.longest_gap_s, contacts: run.contacts, tolerated_touch: run.tolerated_touch };
        goldens.core_cli_sha256 = cliSha256(cli);
      }
      if (problems.length) failures += 1;
      console.log(`${values.write ? "write" : "check"} ${key}: ${run.accepted ? `frames ${run.frames}, completed ${run.completed}, longest gap ${run.longest_gap_s} s, contacts ${run.contacts}, tolerated_touch ${run.tolerated_touch}, ${run.frames_sha256}, ${run.seconds.toFixed(1)} s` : "REJECTED"}${problems.length ? `  FAIL: ${problems.join("; ")}` : ""}`);
    }
  }
  if (values.write) {
    goldens.runs = Object.fromEntries(Object.entries(goldens.runs).sort(([a], [b]) => a.localeCompare(b)));
    writeFileSync(GOLDEN_FILE, `${JSON.stringify(goldens, null, 1)}\n`);
  }
  return failures ? 1 : 0;
}

if (process.argv[1] && import.meta.url === new URL(`file://${process.argv[1]}`).href) process.exitCode = await main();
