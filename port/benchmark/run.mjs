// junction-bench suite v2 runner (v0.5 Task 9): a thin shell over runBenchV1 (port/bench-v1.mjs), which keeps the episode, record, planner and report logic.
//
//   node port/benchmark/run.mjs --split dev --planner B-EVENT|B-RULE|B-CV|B-CAP --out <dir> [--scenarios id,id] [--seeds N]
//   node port/benchmark/run.mjs --split test --planner all --out <dir> --freeze <freeze.json>
//
// dev: the whole list (or --scenarios) at the dev seeds. test: only against a junction-bench-freeze-v1 record whose split is test, that matches the list now and has
// not run yet (spec 6.2); the seeds per template are the freeze's; the planners are the freeze's, in one invocation (`--planner all`), counted as one baseline run, and
// the count is written to the freeze file before the first episode runs, so an interrupted baseline is not silently repeated.
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { PLANNERS, runBenchV1 } from "../bench-v1.mjs";
import { seedsFor } from "../bench.mjs";
import { buildV1Report } from "../report.mjs";
import { FREEZE_SCHEMA, recordBaselineRun } from "./freeze.mjs";
import { freezeMismatch, suiteV2, v2Steps } from "./suite-v2.mjs";

const USAGE = `usage: node port/benchmark/run.mjs --split dev|test --planner ${[...Object.keys(PLANNERS), "all"].join("|")} --out <dir> [--scenarios id,id] [--seeds N] [--freeze <file>]`;
class UsageError extends Error {}
const FLAGS = ["--split", "--planner", "--out", "--scenarios", "--seeds", "--freeze"];

function parseArgs(argv) {
  const options = {};
  for (let index = 0; index < argv.length; index += 2) {
    if (!FLAGS.includes(argv[index])) throw new UsageError(`Unknown option ${argv[index]}`);
    if (argv[index + 1] === undefined || argv[index + 1].startsWith("--")) throw new UsageError(`${argv[index]} needs a value`);
    options[argv[index].slice(2)] = argv[index + 1];
  }
  const split = options.split ?? "dev";
  if (!["dev", "test"].includes(split)) throw new UsageError(`--split must be dev or test: ${split}`);
  if (!options.planner) throw new UsageError("--planner is required");
  if (options.planner !== "all" && !Object.hasOwn(PLANNERS, options.planner)) throw new UsageError(`Unknown planner ${options.planner}; one of ${Object.keys(PLANNERS).join(", ")}, all`);
  if (!options.out) throw new UsageError("--out is required");
  return { split, planner: options.planner, out: resolve(options.out), freezePath: options.freeze ? resolve(options.freeze) : null,
    scenarioIds: options.scenarios ? options.scenarios.split(",").filter(Boolean) : null, seedCount: options.seeds === undefined ? undefined : Number(options.seeds) };
}

function loadFreeze(options) {
  if (!options.freezePath) throw new UsageError("--split test needs --freeze <file>: the test baseline runs against a freeze record, once");
  let freeze;
  try { freeze = JSON.parse(readFileSync(options.freezePath, "utf8")); } catch (error) { throw new UsageError(`cannot read the freeze record ${options.freezePath}: ${error.message}`); }
  if (freeze?.schema !== FREEZE_SCHEMA || freeze.manifest?.split !== "test") throw new UsageError(`${options.freezePath} is not a ${FREEZE_SCHEMA} record of the test split`);
  if (options.scenarioIds || options.seedCount !== undefined) throw new UsageError("the test baseline takes its templates and seeds from the freeze record, not --scenarios or --seeds");
  if (options.planner !== "all") throw new UsageError("the test baseline runs all the freeze's planners in one invocation: --planner all");
  const mismatch = freezeMismatch(freeze);
  if (mismatch) throw new UsageError(`the freeze record does not match suite-v2: ${mismatch}`);
  recordBaselineRun(freeze); // throws test_split_already_run when it already ran
  return freeze;
}

// One planner over the template groups (one runBenchV1 call per distinct seed list), the groups' records in one report.
async function runPlanner({ planner, split, out, groups, command, runBench }) {
  const records = [];
  let last = null;
  for (const { scenarioIds, seeds } of groups) {
    last = await runBench({ split, planner, templates: suiteV2().templates, scenarioIds, seeds, out, command, steps: v2Steps });
    records.push(...last.records);
  }
  if (groups.length === 1) return last;
  const report = buildV1Report(records, { perTemplateSuite: true });
  try { writeFileSync(join(out, "report.json"), `${JSON.stringify(report, null, 2)}\n`); } catch (error) { report.report_error = `writing report.json failed: ${error.message}`; }
  return { records, report };
}

export async function main(argv, { runBench = runBenchV1, stdout = process.stdout, stderr = process.stderr } = {}) {
  let options, freeze = null;
  try {
    options = parseArgs(argv);
    if (options.split === "test") freeze = loadFreeze(options);
    for (const id of options.scenarioIds ?? []) if (!suiteV2().templates.has(id)) throw new UsageError(`Unknown suite-v2 scenario: ${id}`);
    if (!process.env.JUNCTION_CORE_CLI) throw new UsageError("JUNCTION_CORE_CLI must name junction_core_cli (the suite runs on the C++ core)");
  } catch (error) {
    if (!(error instanceof UsageError) && error.code !== "test_split_already_run") throw error;
    stderr.write(`${error.message}\n${USAGE}\n`);
    return 2;
  }
  const command = `node port/benchmark/run.mjs ${argv.join(" ")}`;
  let groups, planners;
  if (freeze) {
    const bySeeds = new Map();
    for (const template of freeze.manifest.templates) {
      if (template.dev_only || template.seeds.length === 0) continue; // a dev-only template stays in the list and is not run on the test split
      const key = JSON.stringify(template.seeds);
      bySeeds.set(key, { seeds: template.seeds, scenarioIds: [...(bySeeds.get(key)?.scenarioIds ?? []), template.id] });
    }
    groups = [...bySeeds.values()];
    planners = freeze.manifest.planners.map(planner => planner.name);
    const counted = recordBaselineRun(freeze, { ran_at: new Date().toISOString() });
    writeFileSync(options.freezePath, `${JSON.stringify(counted, null, 2)}\n`);
  } else {
    groups = [{ scenarioIds: options.scenarioIds ?? [...suiteV2().templates.keys()], seeds: seedsFor("dev", options.seedCount) }];
    planners = [options.planner];
  }
  let failed = false;
  for (const planner of planners) {
    const out = freeze ? join(options.out, planner) : options.out;
    mkdirSync(out, { recursive: true });
    const { report } = await runPlanner({ planner, split: options.split, out, groups, command, runBench });
    stdout.write(`${report.episodes} episodes (${options.split}, ${planner}): ${report.failures.length} failed; report ${join(out, "report.json")}\n`);
    for (const warning of report.warnings) stderr.write(`warning: ${warning}\n`);
    failed ||= Boolean(report.report_error || report.record_errors.length);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
