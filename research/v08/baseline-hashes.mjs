// v0.8 T0 (plan Task 0 Step 4): the named baseline table of v0.8. Every v0.8 task must reproduce it while its new fields and options are absent.
//
//   node research/v08/baseline-hashes.mjs [--packages] [--long] [--only a,b] [--root <dir>] [--out <file>] [--check <expected.json>]
//
// --packages  the 15 named packages of research/v07/baseline-packages.mjs (12 plus the 3 supplementary): `stream_sha256` (reference), raw stdout and
//             frame-row hashes, line count. The packages are written into `--root` (made when missing; a name that exists there is an error).
// --long      the three named long runs, each in its own fresh `node --expose-gc` process, planner B-RULE (the core's own driver), dev seeds only:
//               long-freeway/10km light seed 1, long-freeway/10km heavy seed 2, long-freeway/100km light seed 1.
//             Per run: frames_sha256 (equal to `long.stream_sha256`, asserted), actions_sha256, scenario_sha256, end reason, ticks.
// --check F   compares the computed rows with the rows of F (a file written by --out) and exits 1 on any difference.
// Neither flag given: both. Needs JUNCTION_CORE_CLI (the core of THIS worktree, D20). Heavy: run it under the heavy lock and thermal-run.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { LongEpisode } from "../../port/long/long-episode.mjs";
import * as rule from "../../port/planners/rule.mjs";
import { baselinePackages, runBaseline, BASELINE_NAMES, SUPPLEMENTARY_NAMES } from "../v07/baseline-packages.mjs";

// The three named long runs. Seeds are dev seeds (the frozen test split starts at 1000001 and is never run here).
export const LONG_RUNS = Object.freeze([
  { name: "long-10km-light-s1", scenario: "long-freeway/10km", demand: "light", seed: 1 },
  { name: "long-10km-heavy-s2", scenario: "long-freeway/10km", demand: "heavy", seed: 2 },
  { name: "long-100km-light-s1", scenario: "long-freeway/100km", demand: "light", seed: 1 },
]);

/** Runs one named long case in this process with the B-RULE planner and returns its hashes. */
export function runLongHashes({ name, scenario, demand, seed }) {
  if (seed >= 1000001) throw new Error("baseline-hashes: refusing a test-split seed");
  const policy = rule.createPlanner();
  const episode = new LongEpisode({ scenarioId: scenario, seed, demand });
  try {
    let result = episode.reset();
    while (!episode.ended) result = episode.step(policy.act(result.obs));
    const record = episode.record({ planner: { name: policy.name, version: policy.version } });
    if (record.frames_sha256 !== record.long.stream_sha256) throw new Error(`${name}: frames_sha256 differs from long.stream_sha256`);
    return { name, scenario, demand, seed, planner: policy.name, frames_sha256: record.frames_sha256, stream_sha256: record.long.stream_sha256,
      actions_sha256: record.actions_sha256, scenario_sha256: record.scenario_sha256, end_reason: record.benchmark.end_reason, episode_ticks: record.benchmark.episode_ticks,
      progress_m: record.benchmark.progress_m, valid: record.long.valid, conserved: record.long.conserved };
  } finally { episode.close(); }
}

const PICK = ["stream_sha256", "raw_sha256", "frame_rows_sha256", "lines"];

async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { packages: { type: "boolean" }, long: { type: "boolean" }, only: { type: "string" }, root: { type: "string" },
    out: { type: "string" }, check: { type: "string" }, "long-one": { type: "string" } } });
  if (values["long-one"]) { // child mode
    const spec = LONG_RUNS.find(run => run.name === values["long-one"]);
    if (!spec) { console.error(`unknown long run ${values["long-one"]}`); return 2; }
    console.log(JSON.stringify(runLongHashes(spec)));
    return 0;
  }
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) { console.error("JUNCTION_CORE_CLI is not set"); return 2; }
  const both = !values.packages && !values.long;
  const only = values.only ? new Set(values.only.split(",").map(item => item.trim()).filter(Boolean)) : null;
  const table = { core_cli: cli.split("/").slice(-1)[0], packages: [], long: [] };
  if (values.packages || both) {
    const names = [...BASELINE_NAMES, ...SUPPLEMENTARY_NAMES].filter(name => !only || only.has(name));
    const packages = await baselinePackages({ root: values.root ?? mkdtempSync(join(tmpdir(), "v08-baseline-")), only: names });
    for (const entry of packages) {
      const row = runBaseline(cli, entry);
      if (row.error) throw new Error(`${row.name}: ${row.error}`);
      table.packages.push({ name: row.name, ...Object.fromEntries(PICK.map(key => [key, row[key]])) });
    }
  }
  if (values.long || both) {
    for (const spec of LONG_RUNS.filter(run => !only || only.has(run.name))) {
      const child = spawnSync(process.execPath, ["--expose-gc", fileURLToPath(import.meta.url), "--long-one", spec.name], { encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
      if (child.status !== 0) throw new Error(`${spec.name}: exit ${child.status}: ${child.stderr.slice(0, 400)}`);
      table.long.push(JSON.parse(child.stdout.trim().split("\n").at(-1)));
    }
  }
  const text = JSON.stringify(table, null, 1);
  if (values.out) writeFileSync(values.out, `${text}\n`);
  let failed = false;
  if (values.check) {
    const expected = JSON.parse(readFileSync(values.check, "utf8"));
    const compare = (kind, key) => {
      for (const row of table[kind]) {
        const want = expected[kind].find(item => item.name === row.name);
        if (!want) { console.error(`${kind} ${row.name}: not in ${values.check}`); failed = true; continue; }
        const keys = kind === "packages" ? PICK : ["frames_sha256", "stream_sha256", "actions_sha256", "scenario_sha256", "end_reason", "episode_ticks"];
        const wrong = keys.filter(k => row[k] !== want[k]);
        console.log(`${kind} ${row.name}: ${wrong.length ? `DIFFERENT (${wrong.join(", ")})` : "identical"}`);
        if (wrong.length) failed = true;
      }
    };
    compare("packages"); compare("long");
  } else console.log(text);
  return failed ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main();
