// junction-bench runner (AV port P1, Task 8; spec §6.4–6.6). For each template and seed it runs the reference episode (B-RULE,
// empty actions), the planner's episode, both run out to the scenario duration for follower delay, and the L0 panel; it writes
// one junction-result-v1 record per episode with a `benchmark` block, the episode's actions.jsonl, and report.json.
//
//   node port/bench.mjs --split dev|test --planner B-RULE|B-CV|B-CAP --out <dir> [--scenarios id,id] [--seeds N]
//
// dev is the default split; test seeds run only when --split test is given, and the report records it (spec §6.2).
// Deterministic for a given seed list: episodes run in suite order and seed order, and wall-clock time appears only in the
// records' started_at / ended_at / wall_s and the report's `timing`.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { canonicalJson, gitInfo, nativeCoreHash, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { buildResult } from "../studio/lab/result.mjs";
import { Episode } from "./episode.mjs";
import { METRIC_DEFINITIONS, METRIC_VERSION, computeL0Metrics } from "./metrics/l0.mjs";
import * as cap from "./planners/cap.mjs";
import * as cv from "./planners/cv.mjs";
import * as rule from "./planners/rule.mjs";
import { PROTOCOL_VERSION } from "./protocol.mjs";
import { buildBenchReport } from "./report.mjs";
import { SPLITS, SUITE_VERSION, TEMPLATES, buildScenario, listScenarios, splitsSha256 } from "./suite/index.mjs";

const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sha256Hex = data => createHash("sha256").update(data).digest("hex");
const moduleSha = name => sha256Hex(readFileSync(new URL(`./planners/${name}.mjs`, import.meta.url)));

export const PLANNERS = Object.freeze(Object.fromEntries([[rule, "rule"], [cv, "cv"], [cap, "cap"]].map(([module, file]) =>
  [module.NAME, Object.freeze({ name: module.NAME, version: module.VERSION, sha256: moduleSha(file), create: module.createPlanner })])));

// Spec §6.5: every test template runs at least 20 seeds, which is the whole test range in port/suite/splits.json. dev has no
// minimum; its default of 5 seeds is a plan call (assumed) so that a bare run stays short.
export const BENCH_SPLIT_DEFAULT_SEEDS = Object.freeze({ dev: 5, test: SPLITS.test.seeds[1] - SPLITS.test.seeds[0] + 1 });

// The first `count` seeds of a split's inclusive range.
export function seedsFor(split, count = BENCH_SPLIT_DEFAULT_SEEDS[split]) {
  if (!Object.hasOwn(BENCH_SPLIT_DEFAULT_SEEDS, split)) throw new Error(`Unknown split ${split}; the bench runs dev or test`);
  const [first, last] = SPLITS[split].seeds;
  if (!Number.isSafeInteger(count) || count < 1 || count > last - first + 1) {
    throw new Error(`--seeds must be 1..${last - first + 1} for the ${split} split, got ${count}`);
  }
  return Array.from({ length: count }, (_, index) => first + index);
}

// Runs one episode to its end with `act`; any throw (constructing the episode, an engine_error, a rejected or invalid action,
// a planner error) ends it as failed. The frames up to that point stay available when the episode exists.
function runEpisode(build, act, createEpisode, role) {
  let episode = null, last = null, error = null;
  try {
    episode = createEpisode(build, role);
    let result = episode.reset();
    while (!episode.ended) {
      result = episode.step(act(result.obs));
      last = result;
    }
  } catch (caught) {
    error = describeError(caught);
  }
  return { episode, last, error };
}

const describeError = caught => `${caught?.code ?? caught?.name ?? "Error"}: ${caught?.message ?? String(caught)}`;

// The bench's own steps, replaceable in tests only (a real bench never passes steps), so that a throw can be injected at each.
const DEFAULT_STEPS = Object.freeze({ buildScenario, createEpisode: build => new Episode({ build }),
  runOut: (build, actions) => Episode.runOut(build, actions), computeL0Metrics });
const EMPTY_PANEL = () => METRIC_DEFINITIONS.map(({ name, unit, calibration }) => ({ name, value: null, unit, calibration }));

const scenarioPath = (out, scenarioId, seed) => join(out, "episodes", ...scenarioId.split("/"), `seed-${seed}`);

function episodeRecord({ split, planner, policy, scenarioId, seed, build, run, reference, metrics, engine, splitsHash, startedAt,
  endedAt, command, warnings }) {
  const failed = run.error !== null;
  const recorded = episode => {
    try {
      return episode?.record() ?? null;
    } catch {
      return null;
    }
  };
  const ours = recorded(run.episode);
  const hashes = { scenario_sha256: ours?.scenario_sha256 ?? build?.scenarioSha256 ?? null,
    actions_sha256: ours?.actions_sha256 ?? null, frames_sha256: ours?.frames_sha256 ?? null };
  const record = buildResult({
    experimentId: `junction-bench/${split}/${planner.name}`, runId: `${planner.name}/${scenarioId}/${seed}`,
    target: { kind: "core", entry: "port/bench.mjs", scenario: scenarioId },
    parameters: { scenario_id: scenarioId, seed, split, planner: planner.name, action_level: "L0" },
    seed, status: failed ? "failed" : "done", error: run.error, warnings, startedAt, endedAt,
    provenance: { source_sha256: engine.source_sha256, native_core_sha256: engine.native_core_sha256,
      git_commit: engine.git_commit, git_dirty: engine.git_dirty, command },
    metrics: metrics.filter(metric => Number.isFinite(metric.value)).map(({ name, value, unit }) => ({ name, value, unit,
      source: `port/metrics/l0.mjs ${METRIC_VERSION}` })),
    outputs: hashes.actions_sha256 ? [{ kind: "replay", path: "actions.jsonl", sha256: hashes.actions_sha256 }] : [],
    validity: { level: "unvalidated", basis: null },
  });
  // buildResult keeps only its own keys; the benchmark block (spec §6.6) goes on afterwards.
  record.benchmark = {
    suite_version: SUITE_VERSION, split, scenario_id: scenarioId, seed, action_level: "L0", protocol_version: PROTOCOL_VERSION,
    planner: { name: planner.name, version: planner.version, sha256: planner.sha256 },
    metric_version: METRIC_VERSION, metrics,
    hashes: { ...hashes, reference_frames_sha256: reference?.error === null ? recorded(reference.episode)?.frames_sha256 ?? null : null },
    splits_sha256: splitsHash,
    // How the planner chose its policy for this episode, when it says (B-CV: first_speed or cruise_at_rest).
    planner_mode: policy?.mode ?? null,
    end_reason: run.episode?.endReason ?? null, end_detail: run.last?.end_detail ?? null,
    episode_ticks: run.episode?.tick ?? null, world_tick: run.episode?.worldTick ?? null,
    // Fix round 1: a reference run that failed while the planner's ran is reported, not only warned about.
    reference_error: reference?.error ?? null,
    template_provenance_sha256: sha256Hex(canonicalJson(TEMPLATES.get(scenarioId).provenance)),
    record_error: null,
  };
  return record;
}

// Writes actions.jsonl (canonical JSON lines, so its sha256 is actions_sha256) and result.json. A failure becomes the
// record's record_error (files may be partial; ledger Tasks 5+6) and never stops the bench.
function writeEpisode(dir, record, actions) {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "actions.jsonl"), actions.map(line => `${canonicalJson(line)}\n`).join(""));
  } catch (error) {
    record.benchmark.record_error = `writing ${dir} failed: ${error.message}; files there may be partial`;
    record.warnings.push(record.benchmark.record_error);
    return;
  }
  try {
    writeFileSync(join(dir, "result.json"), `${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    record.benchmark.record_error = `writing ${join(dir, "result.json")} failed: ${error.message}; files there may be partial`;
    record.warnings.push(record.benchmark.record_error);
  }
}

export async function currentEngine() {
  const git = await gitInfo(ROOT);
  return { source_sha256: (await sourceFingerprint(ROOT)).sha256, native_core_sha256: await nativeCoreHash(),
    git_commit: git.commit, git_dirty: git.dirty };
}

// runBench({ split, planner, scenarioIds?, seeds?, out?, engine?, command?, steps? }) -> { records, report }. `steps` replaces
// buildScenario, createEpisode, runOut or computeL0Metrics (tests inject throws through it). `planner` is a name in
// PLANNERS or a { name, version, sha256, create } descriptor; `create({ scenarioId, seed })` gives a fresh planner per episode.
export async function runBench({ split = "dev", planner: plannerOption, scenarioIds = null, seeds = null, out = null,
  engine = null, command = null, steps: stepOverrides = {} } = {}) {
  const steps = { ...DEFAULT_STEPS, ...stepOverrides };
  const planner = typeof plannerOption === "string" ? PLANNERS[plannerOption] : plannerOption;
  if (!planner) throw new Error(`Unknown planner ${plannerOption}; one of ${Object.keys(PLANNERS).join(", ")}`);
  const seedList = seeds ?? seedsFor(split);
  const [first, last] = SPLITS[split]?.seeds ?? [];
  if (!SPLITS[split] || !seedList.every(seed => Number.isSafeInteger(seed) && seed >= first && seed <= last)) {
    throw new Error(`seeds ${seedList.join(", ")} are not all in the ${split} split`);
  }
  const ids = scenarioIds ?? listScenarios().map(row => row.id);
  for (const id of ids) if (!TEMPLATES.has(id)) throw new Error(`Unknown v0 scenario: ${id}`);
  const engineInfo = engine ?? await currentEngine();
  const splitsHash = splitsSha256();
  const isRule = planner === PLANNERS["B-RULE"];
  const records = [];
  for (const scenarioId of ids) {
    for (const seed of seedList) {
      const startedAt = Date.now();
      const warnings = [];
      let build = null, reference = null, run = null, policy = null, metrics = EMPTY_PANEL(), stage = "buildScenario";
      // Fix round 1: whatever throws inside one episode becomes that episode's failed record; the bench always reaches
      // report.json.
      try {
        build = steps.buildScenario(scenarioId, seed);
        stage = "reference episode";
        reference = runEpisode(build, () => null, steps.createEpisode, "reference");
        stage = "planner";
        policy = isRule ? null : planner.create({ scenarioId, seed });
        run = isRule ? reference : runEpisode(build, obs => policy.act(obs), steps.createEpisode, "planner");
        if (reference.error !== null) warnings.push(`reference episode failed (${reference.error}); follower delay is null`);
        // Follower delay needs both runs, run out until traffic clears (Task 7 ruling, fix round 1); a failed run has nothing
        // to continue.
        const usable = run.error === null && reference.error === null;
        stage = "run-out";
        const runOut = usable ? { reference: steps.runOut(build, reference.episode.record().actions) } : null;
        if (runOut) runOut.frames = isRule ? runOut.reference : steps.runOut(build, run.episode.record().actions);
        stage = "metrics";
        if (run.episode) {
          metrics = steps.computeL0Metrics({ frames: run.episode.frames(), egoId: build.ego.id,
            reference: usable ? reference.episode.frames() : null, runOut });
        }
      } catch (caught) {
        run = { episode: run?.episode ?? null, last: run?.last ?? null, error: `bench ${stage} failed: ${describeError(caught)}` };
        metrics = EMPTY_PANEL();
      }
      const record = episodeRecord({ split, planner, policy, scenarioId, seed, build, run, reference, metrics, engine: engineInfo,
        splitsHash, startedAt, endedAt: Date.now(), command, warnings });
      // B-RULE's run is its reference: a failure there is the record's own, not a separate reference failure.
      if (isRule) record.benchmark.reference_error = null;
      if (out !== null) {
        let actions = [];
        try {
          actions = run.episode?.record().actions ?? [];
        } catch { /* reset never ran: no actions */ }
        writeEpisode(scenarioPath(out, scenarioId, seed), record, actions);
      }
      records.push(record);
    }
  }
  const report = buildBenchReport(records);
  if (out !== null) {
    try {
      mkdirSync(out, { recursive: true });
      writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`);
    } catch (error) {
      report.report_error = `writing ${join(out, "report.json")} failed: ${error.message}`;
    }
  }
  return { records, report };
}

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 1) {
    const flag = argv[index];
    const value = argv[index + 1];
    if (!["--split", "--planner", "--out", "--scenarios", "--seeds"].includes(flag)) throw new Error(`Unknown option ${flag}`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    options[flag.slice(2)] = value;
    index += 1;
  }
  if (!options.planner) throw new Error("--planner is required");
  if (!options.out) throw new Error("--out is required");
  return {
    split: options.split ?? "dev", planner: options.planner, out: resolve(options.out),
    scenarioIds: options.scenarios ? options.scenarios.split(",").filter(Boolean) : null,
    seedCount: options.seeds === undefined ? undefined : Number(options.seeds),
  };
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
    options.seeds = seedsFor(options.split, options.seedCount);
  } catch (error) {
    process.stderr.write(`${error.message}\nusage: node port/bench.mjs --split dev|test --planner ${Object.keys(PLANNERS).join("|")} ` +
      "--out <dir> [--scenarios id,id] [--seeds N]\n");
    return 2;
  }
  const command = `node port/bench.mjs ${argv.join(" ")}`;
  const { report } = await runBench({ ...options, command });
  const failed = report.failures.length, timeouts = report.timeouts.length;
  process.stdout.write(`${report.episodes} episodes (${options.split}, ${options.planner}): ${failed} failed, ${timeouts} timeouts; ` +
    `report ${join(options.out, "report.json")}\n`);
  for (const warning of report.warnings) process.stderr.write(`warning: ${warning}\n`);
  if (report.report_error) {
    process.stderr.write(`${report.report_error}\n`);
    return 1;
  }
  return report.record_errors.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = await main(process.argv.slice(2));
}
