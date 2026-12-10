// v0.9 T0 (plan Task 0): the named baseline table of v0.9 (same 15 packages and 3 long runs as research/v08/baseline-hashes.mjs, which this file extends).
// Every v0.9 C++ task must reproduce it while its new fields are absent; T2 reproduces it under behaviour_legacy "pre-g27".
//
//   node research/v09/baseline-hashes.mjs [--packages] [--long] [--only a,b] [--root <dir>] [--out <file>] [--check <expected.json>]
//
// --packages  the 15 named packages of research/v07/baseline-packages.mjs (12 plus the 3 supplementary): `stream_sha256` (reference), raw stdout and
//             frame-row hashes, line count. The packages are written into `--root` (made when missing; a name that exists there is an error).
// --long      the three named long runs, each in its own fresh `node --expose-gc` process, planner B-RULE (the core's own driver), dev seeds only:
//               long-freeway/10km light seed 1, long-freeway/10km heavy seed 2, long-freeway/100km light seed 1.
//             Per run: frames_sha256 (equal to `long.stream_sha256`, asserted), actions_sha256, scenario_sha256, end reason, ticks.
// --legacy-keys  (raw_sha256 is then not compared: line 0 echoes the extra key)  runs every package and long run with closed_loop.stream_keys "pre-g27" (v0.9 T2): the pre-v0.9 draw keys and no `light` on red_overrun. The
//             whole table must then be `identical` to the committed one (the proof that the T2 key change is the only change). The echoed manifest drops stream_keys
//             before hashing (research/v07/baseline-packages.mjs streamSha256); a long run's scenario_sha256 is computed before the key is set, so it is unchanged.
// Two committed tables: research/v09/baseline-hashes.json is the T0 table (the pre-v0.9 keys: `--legacy-keys --check` must stay identical, 18 of 18);
// research/v09/baseline-hashes-t2.json is the table of the default keys after T2 (8 rows differ from T0: lanechange by batch 3, the 7 packages with red_overrun by
// batch 4; see docs/superpowers/research/2026-12-09-v09-repin.md). Tasks after T2 check "absent => identical" against the T2 table, without --legacy-keys.
// --moto-off  (v10 T1; raw_sha256 is then not compared, as with --legacy-keys) sets closed_loop.motorcycle_lateral "off" in every package and long run: the table must be `identical` to the committed
//             one (the proof that the v10 motorcycle-lateral derivation is the only change). Combines with --legacy-keys for the T0 table.
// --exposure  also records, per package, which T2 batches the run can reach (see `exposureOf`); recorded only, never compared by --check.
// --check F   compares the computed rows with the rows of F (a file written by --out) and exits 1 on any difference.
// Neither flag given: both. Needs JUNCTION_CORE_CLI (the core of THIS worktree, D20). Heavy: run it under the heavy lock and thermal-run.
import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { LongEpisode } from "../../port/long/long-episode.mjs";
import * as rule from "../../port/planners/rule.mjs";
import { buildScenario } from "../../port/suite/long-freeway/index.mjs";
import { baselinePackages, runBaseline, BASELINE_NAMES, SUPPLEMENTARY_NAMES } from "../v07/baseline-packages.mjs";

// The three named long runs. Seeds are dev seeds (the frozen test split starts at 1000001 and is never run here).
export const LONG_RUNS = Object.freeze([
  { name: "long-10km-light-s1", scenario: "long-freeway/10km", demand: "light", seed: 1 },
  { name: "long-10km-heavy-s2", scenario: "long-freeway/10km", demand: "heavy", seed: 2 },
  { name: "long-100km-light-s1", scenario: "long-freeway/100km", demand: "light", seed: 1 },
]);

/** Runs one named long case in this process with the B-RULE planner and returns its hashes. */
export function runLongHashes({ name, scenario, demand, seed }, { legacyKeys = false, motoOff = false } = {}) {
  if (seed >= 1000001) throw new Error("baseline-hashes: refusing a test-split seed");
  const policy = rule.createPlanner();
  let build;
  if (legacyKeys || motoOff) { // the same build LongEpisode makes, with the draw-key switch set in its manifest (scenarioSha256 was computed before: unchanged)
    build = buildScenario(scenario, seed, { demand });
    if (legacyKeys) build.scenario.manifest.closed_loop.stream_keys = "pre-g27";
    if (motoOff) build.scenario.manifest.closed_loop.motorcycle_lateral = "off"; // v10 T1: the switch that must reproduce v0.9
  }
  const episode = new LongEpisode({ scenarioId: scenario, seed, demand, ...(build && { build }) });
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

/** Walks every JSON value of `value` and calls `visit(key, child)` for each object member. */
function walkJson(value, visit) {
  if (Array.isArray(value)) { for (const item of value) walkJson(item, visit); return; }
  if (value && typeof value === "object") for (const [key, child] of Object.entries(value)) { visit(key, child); walkJson(child, visit); }
}

/**
 * Static and dynamic exposure of a package to the two T2 batches (batch 3: the C++ random-draw keys of reaction traits, interaction draws, prohibited crossing and
 * stop compliance; batch 4: the `light` field of `red_overrun`). Reads the package's own *.json files (never fixtures) and the event counts of the run.
 */
export function exposureOf(dir, row) {
  const found = { interaction: false, stop_compliance: false, crossing_willingness_partial: 0 };
  for (const name of readdirSync(dir).filter(file => file.endsWith(".json"))) {
    walkJson(JSON.parse(readFileSync(join(dir, name), "utf8")), (key, child) => {
      if (key === "interaction" && child && typeof child === "object") found.interaction = true;
      if (key === "stop_compliance" && child && typeof child === "object") found.stop_compliance = true;
      if (key === "willingness_probability" && typeof child === "number" && child > 0 && child < 1) found.crossing_willingness_partial += 1;
    });
  }
  const events = row.event_counts ?? {};
  return { ...found, red_overrun_events: events.red_overrun ?? 0, batch3_reachable: found.interaction || found.stop_compliance || found.crossing_willingness_partial > 0,
    batch4_reachable: (events.red_overrun ?? 0) > 0 };
}

async function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({ args: argv, options: { packages: { type: "boolean" }, long: { type: "boolean" }, only: { type: "string" }, root: { type: "string" },
    out: { type: "string" }, check: { type: "string" }, exposure: { type: "boolean" }, "legacy-keys": { type: "boolean" }, "moto-off": { type: "boolean" }, "long-one": { type: "string" } } });
  const legacyKeys = values["legacy-keys"] === true;
  const motoOff = values["moto-off"] === true; // v10 T1: closed_loop.motorcycle_lateral "off" (the stream hash drops the key from the echo, research/v07/baseline-packages.mjs)
  if (values["long-one"]) { // child mode
    const spec = LONG_RUNS.find(run => run.name === values["long-one"]);
    if (!spec) { console.error(`unknown long run ${values["long-one"]}`); return 2; }
    console.log(JSON.stringify(runLongHashes(spec, { legacyKeys, motoOff })));
    return 0;
  }
  const cli = process.env.JUNCTION_CORE_CLI;
  if (!cli) { console.error("JUNCTION_CORE_CLI is not set"); return 2; }
  const both = !values.packages && !values.long;
  const only = values.only ? new Set(values.only.split(",").map(item => item.trim()).filter(Boolean)) : null;
  const table = { core_cli: cli.split("/").slice(-1)[0], packages: [], long: [] };
  if (values.packages || both) {
    const names = [...BASELINE_NAMES, ...SUPPLEMENTARY_NAMES].filter(name => !only || only.has(name));
    const packages = await baselinePackages({ root: values.root ?? mkdtempSync(join(tmpdir(), "v09-baseline-")), only: names });
    for (const entry of packages) {
      if (legacyKeys || motoOff) { // set closed_loop.stream_keys / motorcycle_lateral in the exported manifest (the core reads them; the stream hash drops them from the echo)
        const file = join(entry.dir, "manifest.json");
        const manifest = JSON.parse(readFileSync(file, "utf8"));
        manifest.closed_loop = { ...manifest.closed_loop, ...(legacyKeys && { stream_keys: "pre-g27" }), ...(motoOff && { motorcycle_lateral: "off" }) };
        writeFileSync(file, `${JSON.stringify(manifest)}\n`);
      }
      const row = runBaseline(cli, entry);
      if (row.error) throw new Error(`${row.name}: ${row.error}`);
      table.packages.push({ name: row.name, ...Object.fromEntries(PICK.map(key => [key, row[key]])), ...(values.exposure && { exposure: exposureOf(entry.dir, row) }) });
    }
  }
  if (values.long || both) {
    for (const spec of LONG_RUNS.filter(run => !only || only.has(run.name))) {
      const child = spawnSync(process.execPath, ["--expose-gc", fileURLToPath(import.meta.url), "--long-one", spec.name, ...(legacyKeys ? ["--legacy-keys"] : []), ...(motoOff ? ["--moto-off"] : [])], { encoding: "utf8", maxBuffer: 1 << 26, env: process.env });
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
        // --legacy-keys: the raw stdout differs from the committed one in line 0 only (the echoed manifest carries stream_keys), so raw_sha256 is not compared;
        // stream_sha256 hashes line 0 without that key plus every other byte, and the frame rows and the line count are compared too.
        const keys = kind === "packages" ? PICK.filter(key => !((legacyKeys || motoOff) && key === "raw_sha256")) : ["frames_sha256", "stream_sha256", "actions_sha256", "scenario_sha256", "end_reason", "episode_ticks"];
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
