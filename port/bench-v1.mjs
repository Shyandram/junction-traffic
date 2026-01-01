// junction-bench v1 runner (G32 v0.3 Task 10a; plan docs/superpowers/plans/2026-12-07-v03-av-interaction-cpp.md). The v1 suite
// (port/suite/v1/index.mjs: the ten v0 templates plus the 25 matrix cells, version 1.0.0) on the C++ backend, scored with
// the v1 panel (port/metrics/v1.mjs: collisions with nuPlan fault classes, minimum time headway and TTC, hard and emergency
// brakes, completion), one junction-result-v1 record per episode with a `benchmark` block, and the v1 report (port/report.mjs
// buildV1Report: a panel per planner and template, no single score). The matrix cells also carry their cell checks (OFF group: A cells and N2; lateral-only: the other B cells)
// (research/g32/v1-checks.mjs) when the planner is B-EVENT, the policy the cells are written for.
//
//   node port/bench-v1.mjs --split dev|test --planner B-EVENT|B-RULE|B-CV|B-CAP --out <dir> [--scenarios id,id] [--seeds N] [--interaction off|on]
// --interaction on runs the whole suite with closed_loop.interaction enabled (Task 9c, research/g32/v1-checks-on.mjs) on every seed of the
// split; the default off group is the Task 9a/10a one.
//
// The v0 episode path (port/bench.mjs, JS world, L0 panel) is untouched. Differences from it, on purpose: every episode runs on the
// C++ core (the matrix cells use boundary fields the JS world rejects), so there is no reference episode and no follower delay
// (runOut is JS-only); a template with `fixedSeed` (the matrix cells) runs once, at the first seed of the split.
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { evaluateCellOn } from "../research/g32/v1-checks-on.mjs";
import { evaluateCell } from "../research/g32/v1-checks.mjs";
import { canonicalJson, gitInfo, sourceFingerprint } from "../studio/lab/provenance.mjs";
import { buildResult } from "../studio/lab/result.mjs";
import { BENCH_SPLIT_DEFAULT_SEEDS, seedsFor } from "./bench.mjs";
import { Episode } from "./episode.mjs";
import { METRIC_DEFINITIONS, METRIC_VERSION, computeV1Metrics } from "./metrics/v1.mjs";
import * as cap from "./planners/cap.mjs";
import * as cv from "./planners/cv.mjs";
import * as event from "./planners/event.mjs";
import * as rule from "./planners/rule.mjs";
import { PROTOCOL_VERSION } from "./protocol.mjs";
import { buildV1Report } from "./report.mjs";
import { INTERACTION_GROUPS, INTERACTION_SWITCH, SPLITS, SUITE_VERSION, TEMPLATES, buildScenario, splitsSha256 } from "./suite/v1/index.mjs";

export { BENCH_SPLIT_DEFAULT_SEEDS, seedsFor };
const ROOT = fileURLToPath(new URL("..", import.meta.url));
const sha256Hex = data => createHash("sha256").update(data).digest("hex");
const moduleSha = name => sha256Hex(readFileSync(new URL(`./planners/${name}.mjs`, import.meta.url)));

export const PLANNERS = Object.freeze(Object.fromEntries([[rule, "rule"], [cv, "cv"], [cap, "cap"], [event, "event"]].map(([module, file]) =>
  [module.NAME, Object.freeze({ name: module.NAME, version: module.VERSION, sha256: moduleSha(file), create: module.createPlanner })])));

const describeError = caught => `${caught?.code ?? caught?.name ?? "Error"}: ${caught?.message ?? String(caught)}`;
const EMPTY_PANEL = () => METRIC_DEFINITIONS.map(({ name, unit, calibration }) => ({ name, value: null, unit, calibration }));
const episodePath = (out, scenarioId, seed) => join(out, "episodes", ...scenarioId.split("/"), `seed-${seed}`);

// Length of the ego's route along lane successors (centreline lengths): the denominator of completion_ratio. A movement-linked
// route is measured by its lanes alone (the movements between lanes are not counted), so the ratio can only be under-reported.
export function routeLengthM(build) {
  const lanes = new Map(build.scenario.map.lanes.map(lane => [lane.id, lane]));
  const length = lane => lane.centerline_m.slice(1).reduce((sum, point, index) => sum + Math.hypot(...point.map((value, axis) => value - lane.centerline_m[index][axis])), 0);
  const { start_lane_id: start, end_lane_id: end } = build.ego.route;
  const previous = new Map([[start, null]]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    if (id === end) {
      let total = 0;
      for (let at = id; at !== null; at = previous.get(at)) total += length(lanes.get(at));
      return total;
    }
    for (const next of lanes.get(id)?.successors ?? []) if (lanes.has(next) && !previous.has(next)) { previous.set(next, id); queue.push(next); }
  }
  return lanes.has(start) ? length(lanes.get(start)) : null;
}

// One episode on the C++ backend with `act`; a throw ends it as failed and the frames up to there stay available.
export function runEpisode(build, act, createEpisode) {
  let episode = null, last = null, error = null, progress = 0;
  try {
    episode = createEpisode(build);
    let result = episode.reset();
    while (!episode.ended) {
      result = episode.step(act(result.obs));
      progress += result.reward_terms?.progress_m ?? 0;
      last = result;
    }
  } catch (caught) {
    error = describeError(caught);
  }
  return { episode, last, error, progress };
}

// metricsOf(episode, build, run, steps): the metric panel of a finished episode (a long-distance episode supplies its own streamed panel, port/benchmark/suite-v2.mjs).
export const DEFAULT_STEPS = Object.freeze({ buildScenario, createEpisode: build => new Episode({ build, backend: "cpp" }), computeV1Metrics, evaluateCell, evaluateCellOn,
  metricsOf: (episode, build, run, steps) => steps.computeV1Metrics({ frames: episode.frames(), egoId: build.ego.id, endReason: episode.endReason, progressM: run.progress,
    routeLengthM: routeLengthM(build) }) });

export async function currentEngine(cliPath = process.env.JUNCTION_CORE_CLI) {
  const git = await gitInfo(ROOT);
  return { source_sha256: (await sourceFingerprint(ROOT)).sha256, native_core_sha256: cliPath ? sha256Hex(readFileSync(cliPath)) : null,
    git_commit: git.commit, git_dirty: git.dirty };
}

// The interaction state a record carries: "on" for the ON group; for the OFF group the template's own state ("off", or "lateral" for the
// Task 9b cells that send a lateral command with only closed_loop.interaction.lateral on).
const interactionState = (template, group) => (group === "on" ? "on" : template.interaction ?? INTERACTION_SWITCH);

// A compact view of one cell's OFF checks for the record and the report: the assertions in full (they are the evidence), the counts
// by kind, and whether a 6.0 m/s2 brake request reached 6.0 (null for cells that have none).
function cellCheckBlock(result) {
  const counts = { hard: 0, status_quo: 0, record: 0 };
  for (const item of result.assertions) counts[item.kind] += 1;
  const six = result.assertions.find(item => item.name === "six_mps2_reached");
  return { group: result.group, checks_version: result.checks_version, ok: result.ok, failed: result.failed, counts,
    six_mps2_reached: six ? six.observed : null, assertions: result.assertions };
}

export function episodeRecord({ split, planner, scenarioId, seed, build, run, metrics, cellCheck, engine, splitsHash, startedAt, endedAt, command, interaction, templates = TEMPLATES }) {
  const failed = run.error !== null;
  let ours = null;
  try { ours = run.episode?.record() ?? null; } catch { ours = null; }
  const hashes = { scenario_sha256: ours?.scenario_sha256 ?? build?.scenarioSha256 ?? null, actions_sha256: ours?.actions_sha256 ?? null,
    frames_sha256: ours?.frames_sha256 ?? null };
  const record = buildResult({
    experimentId: `junction-bench-v1/${split}/${planner.name}`, runId: `${planner.name}/${scenarioId}/${seed}`,
    target: { kind: "core", entry: "port/bench-v1.mjs", scenario: scenarioId },
    parameters: { scenario_id: scenarioId, seed, split, planner: planner.name, action_level: "L0", backend: "cpp", interaction: interactionState(templates.get(scenarioId), interaction) },
    seed, status: failed ? "failed" : "done", error: run.error, warnings: [], startedAt, endedAt,
    provenance: { source_sha256: engine.source_sha256, native_core_sha256: engine.native_core_sha256, git_commit: engine.git_commit,
      git_dirty: engine.git_dirty, command },
    metrics: metrics.filter(metric => Number.isFinite(metric.value)).map(({ name, value, unit }) => ({ name, value, unit, source: `port/metrics/v1.mjs ${METRIC_VERSION}` })),
    outputs: hashes.actions_sha256 ? [{ kind: "replay", path: "actions.jsonl", sha256: hashes.actions_sha256 }] : [],
    validity: { level: "unvalidated", basis: null },
  });
  const template = templates.get(scenarioId);
  record.benchmark = {
    suite_version: template.suiteVersion ?? SUITE_VERSION, split, scenario_id: scenarioId, cell: template.cell ?? null, seed, action_level: "L0", protocol_version: PROTOCOL_VERSION,
    backend: "cpp", interaction: interactionState(template, interaction),
    planner: { name: planner.name, version: planner.version, sha256: planner.sha256 },
    metric_version: METRIC_VERSION, metrics, hashes, splits_sha256: splitsHash,
    cell_check: cellCheck,
    end_reason: run.episode?.endReason ?? null, end_detail: run.last?.end_detail ?? null,
    episode_ticks: run.episode?.tick ?? null, world_tick: run.episode?.worldTick ?? null,
    template_provenance_sha256: sha256Hex(canonicalJson(interaction === "on" ? template.provenanceOn ?? { base: template.provenance, interaction: build?.interactionBlock ?? null } : template.provenance)),
    record_error: null,
  };
  if (ours?.long) record.benchmark.long = ours.long;
  return record;
}

function writeEpisode(dir, record, actions) {
  try {
    mkdirSync(dir, { recursive: true });
    writeFileSync(join(dir, "actions.jsonl"), actions.map(line => `${canonicalJson(line)}\n`).join(""));
    writeFileSync(join(dir, "result.json"), `${JSON.stringify(record, null, 2)}\n`);
  } catch (error) {
    record.benchmark.record_error = `writing ${dir} failed: ${error.message}; files there may be partial`;
    record.warnings.push(record.benchmark.record_error);
  }
}

// runBenchV1({ split, planner, scenarioIds?, seeds?, out?, engine?, command?, steps? }) -> { records, report }.
export async function runBenchV1({ split = "dev", planner: plannerOption, scenarioIds = null, seeds = null, out = null, engine = null,
  command = null, interaction = INTERACTION_SWITCH, templates = TEMPLATES, steps: stepOverrides = {} } = {}) {
  if (!INTERACTION_GROUPS.includes(interaction)) throw new Error(`interaction must be one of ${INTERACTION_GROUPS.join(", ")}: ${interaction}`);
  const steps = { ...DEFAULT_STEPS, ...stepOverrides };
  const planner = typeof plannerOption === "string" ? PLANNERS[plannerOption] : plannerOption;
  if (!planner) throw new Error(`Unknown planner ${plannerOption}; one of ${Object.keys(PLANNERS).join(", ")}`);
  const seedList = seeds ?? seedsFor(split);
  const [first, last] = SPLITS[split]?.seeds ?? [];
  if (!SPLITS[split] || !seedList.every(seed => Number.isSafeInteger(seed) && seed >= first && seed <= last)) {
    throw new Error(`seeds ${seedList.join(", ")} are not all in the ${split} split`);
  }
  // ON: the whole suite. The matrix cells carry their ON checks; a v0 template runs with the same interaction block and no check.
  const ids = scenarioIds ?? [...templates.keys()];
  for (const id of ids) if (!templates.has(id)) throw new Error(`Unknown v1 scenario: ${id}`);
  const engineInfo = engine ?? await currentEngine();
  const splitsHash = splitsSha256();
  const records = [];
  for (const scenarioId of ids) {
    const template = templates.get(scenarioId);
    // OFF: a cell is seed-independent, one run. ON: the master seed is the trait seed, so every seed is a different driver population.
    for (const seed of template.fixedSeed && interaction === "off" ? seedList.slice(0, 1) : seedList) {
      const startedAt = Date.now();
      let build = null, run = { episode: null, last: null, error: null, progress: 0 }, metrics = EMPTY_PANEL(), cellCheck = null, stage = "buildScenario";
      try {
        build = steps.buildScenario(scenarioId, seed, { interaction });
        stage = "planner";
        const policy = planner.create({ scenarioId, seed, build });
        run = runEpisode(build, obs => policy.act(obs), steps.createEpisode);
        stage = "metrics";
        if (run.episode) {
          const frames = run.episode.frames();
          metrics = steps.metricsOf(run.episode, build, run, steps);
          // The OFF-group checks belong to the scripted-event policy: the other planners leave the ego's event out.
          if (template.cell && planner.name === event.NAME && run.error === null) {
            stage = "cell check";
            cellCheck = cellCheckBlock(interaction === "on"
              ? steps.evaluateCellOn(template.cell, frames, { roles: build.roles, endReason: run.episode.endReason, build })
              : steps.evaluateCell(template.cell, frames, { roles: build.roles, endReason: run.episode.endReason, params: build.params }));
          }
        }
      } catch (caught) {
        run = { episode: run.episode ?? null, last: run.last ?? null, error: `bench ${stage} failed: ${describeError(caught)}`, progress: run.progress };
        metrics = EMPTY_PANEL();
      }
      const record = episodeRecord({ split, planner, scenarioId, seed, build, run, metrics, cellCheck, engine: engineInfo, splitsHash, startedAt,
        endedAt: Date.now(), command, interaction, templates });
      if (out !== null) {
        let actions = [];
        try { actions = run.episode?.record().actions ?? []; } catch { /* reset never ran: no actions */ }
        writeEpisode(episodePath(out, scenarioId, seed), record, actions);
      }
      records.push(record);
    }
  }
  const report = buildV1Report(records, { perTemplateSuite: templates !== TEMPLATES });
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
    if (!["--split", "--planner", "--out", "--scenarios", "--seeds", "--interaction"].includes(flag)) throw new Error(`Unknown option ${flag}`);
    if (value === undefined || value.startsWith("--")) throw new Error(`${flag} needs a value`);
    options[flag.slice(2)] = value;
    index += 1;
  }
  if (!options.planner) throw new Error("--planner is required");
  if (options.interaction !== undefined && !INTERACTION_GROUPS.includes(options.interaction)) throw new Error(`--interaction must be one of ${INTERACTION_GROUPS.join(", ")}`);
  if (!options.out) throw new Error("--out is required");
  return { split: options.split ?? "dev", planner: options.planner, out: resolve(options.out),
    scenarioIds: options.scenarios ? options.scenarios.split(",").filter(Boolean) : null, interaction: options.interaction ?? INTERACTION_SWITCH, seedCount: options.seeds === undefined ? undefined : Number(options.seeds) };
}

async function main(argv) {
  let options;
  try {
    options = parseArgs(argv);
    options.seeds = seedsFor(options.split, options.seedCount);
    if (!process.env.JUNCTION_CORE_CLI) throw new Error("JUNCTION_CORE_CLI must name junction_core_cli (the v1 suite runs on the C++ core)");
  } catch (error) {
    process.stderr.write(`${error.message}\nusage: node port/bench-v1.mjs --split dev|test --planner ${Object.keys(PLANNERS).join("|")} --out <dir> [--scenarios id,id] [--seeds N] [--interaction off|on]\n`);
    return 2;
  }
  const { report } = await runBenchV1({ ...options, command: `node port/bench-v1.mjs ${argv.join(" ")}` });
  process.stdout.write(`${report.episodes} episodes (${options.split}, ${options.planner}): ${report.failures.length} failed; ` +
    `${report.cells.passed}/${report.cells.checked} ${options.interaction.toUpperCase()} cell checks pass; report ${join(options.out, "report.json")}\n`);
  for (const warning of report.warnings) process.stderr.write(`warning: ${warning}\n`);
  return report.report_error || report.record_errors.length ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
