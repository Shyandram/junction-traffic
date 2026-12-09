// v0.9 Task 23: the holdout gate, AMIT part (labelled A06, report-only A04 and A05). Registered before any holdout row was read ("T23 登記").
// Every clip is gated through the merged ledger (parity/ledger-v2.mjs assertVerifiedV2) with the purpose given by --purpose (`score_holdout` for the
// holdout run; `develop` only for the rehearsal on a development clip). One run per (engine, clip, seed): an existing record is never redone.
//
//   node research/v09/holdout-run.mjs amit-prepare --suite A06|A04|A05 | --clips A02-01,.. --purpose P --dir DIR [--fixtures]
//   node research/v09/holdout-run.mjs amit-run     --engine junction|sumo|sumo-default --clips .. --purpose P --dir DIR [--seeds 42,43] [--max-seconds S]
//   node research/v09/holdout-run.mjs amit-analyse --suites A06,A04,A05 [--labelled A06] --dir DIR --out FILE
// Exit 3 = not finished (resumable). Heavy calls go under `flock /tmp/junction-heavy.lock` and thermal-run.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";

import { junctionCppRun } from "../../parity/amit-run-cpp.mjs";
import { sumoRun } from "../../parity/amit-run.mjs";
import { experimentOutcomes, loadExperiment } from "../../parity/experiment.mjs";
import { loadLedgerV2 } from "../../parity/ledger-v2.mjs";
import { loadLockedProtocol, protocolSha256, requireDelta } from "../../parity/protocol.mjs";
import { loadLockedProtocolV2 } from "../../parity/protocol-v2.mjs";
import { PRIMARY } from "./confirmation.mjs";
import { loadBase } from "./closed-loop-fit.mjs";
import { r0Of } from "./confirmation-run.mjs";
import { FROZEN_PATH, loadFrozen } from "./frozen-params.mjs";
import { AMIT_SEEDS, ENGINES, amitSitePlan, hasRecord, holdoutOverride, labelCounts, loadProbes, perClipErrors, planOf, prepareAmitClip, readRecord,
  recordPath, suiteCollisions, suiteContrast, suiteTerms, sumoDefaultVariant } from "./holdout.mjs";
import { ankengAnalyseCommand, ankengRunCommand } from "./holdout-ankeng.mjs";
import { seattleCommand, yingcaiCommand } from "./holdout-external.mjs";
import { variantOf } from "./sumo-calibrate.mjs";

const flag = (argv, name, fallback) => { const at = argv.indexOf(name); return at < 0 ? fallback : argv[at + 1]; };
const has = (argv, name) => argv.includes(name);
const writeJson = (path, doc) => writeFileSync(path, `${JSON.stringify(doc, null, 1)}\n`);
const hash = path => createHash("sha256").update(readFileSync(path)).digest("hex");

/** Count and combined SHA-256 of the run records of a directory (sorted names with their own hashes). */
function runRecordsHash(runsDir) {
  const names = existsSync(runsDir) ? readdirSync(runsDir).filter(n => n.endsWith(".json")).sort() : [];
  return { count: names.length, combined_sha256: createHash("sha256").update(names.map(n => `${n}:${hash(join(runsDir, n))}`).join("\n")).digest("hex") };
}

function clipsOf(argv, plan) {
  const suite = flag(argv, "--suite");
  if (suite) return plan.suites[suite] ?? (() => { throw new Error(`unknown suite ${suite}`); })();
  const clips = (flag(argv, "--clips") ?? "").split(",").filter(Boolean);
  if (!clips.length) throw new Error("name --suite or --clips");
  return clips;
}

async function prepareCommand(argv) {
  const dir = resolve(flag(argv, "--dir"));
  const purpose = flag(argv, "--purpose");
  if (!["score_holdout", "develop"].includes(purpose)) throw new Error("--purpose must be score_holdout or develop");
  const plan = planOf(loadLockedProtocolV2());
  const clips = clipsOf(argv, plan);
  if (purpose === "score_holdout") for (const clip of clips) if (![...plan.labelled, ...plan.reportOnly].includes(clip)) throw new Error(`${clip} is not in the holdout plan`);
  mkdirSync(dir, { recursive: true });
  const ledger = loadLedgerV2();
  const protocol = loadLockedProtocol();
  const probes = loadProbes();
  const rows = [];
  for (const clip of clips) {
    const row = await prepareAmitClip(clip, { ledger, purpose, dir, protocol, probes, fixtures: has(argv, "--fixtures") });
    rows.push(row);
    process.stdout.write(`${JSON.stringify({ clip, scorable: row.scorable, ...(row.scorable ? {} : { stage: row.stage }) })}\n`);
  }
  const path = join(dir, "prepared.json");
  const previous = existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : {};
  writeJson(path, { ...previous, ...Object.fromEntries(rows.map(({ manifest: _m, ...row }) => [row.clip, row])) });
  return 0;
}

async function runCommand(argv) {
  const engine = flag(argv, "--engine");
  if (!ENGINES.includes(engine)) throw new Error(`--engine must be one of ${ENGINES}`);
  const dir = resolve(flag(argv, "--dir"));
  const purpose = flag(argv, "--purpose");
  const maxSeconds = Number(flag(argv, "--max-seconds", Infinity));
  const seeds = flag(argv, "--seeds") ? flag(argv, "--seeds").split(",").map(Number) : AMIT_SEEDS;
  const plan = planOf(loadLockedProtocolV2());
  const clips = clipsOf(argv, plan);
  const runs = join(dir, "runs");
  mkdirSync(runs, { recursive: true });
  const prepared = JSON.parse(readFileSync(join(dir, "prepared.json"), "utf8"));
  const protocol = loadLockedProtocol();
  const frozen = loadFrozen();
  const site = amitSitePlan();
  const fixtures = has(argv, "--fixtures");
  const start = JSON.parse(readFileSync(new URL("./results/direct-start.json", import.meta.url), "utf8"));
  const base = engine === "junction" ? loadBase(start) : null;
  const t0 = performance.now();
  let done = 0;
  for (const clip of clips) {
    if (!prepared[clip]?.scorable) continue;
    for (const seed of seeds) {
      if (hasRecord(runs, engine, clip, seed)) continue;
      if ((performance.now() - t0) / 1000 > maxSeconds) { process.stdout.write(`${JSON.stringify({ done: false, engine, written: done })}\n`); return 3; }
      const manifest = join(dir, "packages", `${clip}-line12`, "manifest.json");
      let run;
      if (engine === "junction") {
        const closedLoop = holdoutOverride(base, frozen.junction.x, { clip, seed, r0: r0Of(protocol, clip), site: fixtures ? { ...site, start_rule: null } : { ...site, start_rule: prepared[clip].start_rule } });
        run = await junctionCppRun(manifest, { variant: "R0", seed, closedLoop, behaviourLegacy: "off", purpose, ...(fixtures ? {} : { channels: site.channels }) });
      } else {
        const variant = engine === "sumo" ? variantOf(frozen.sumo.x, "frozen") : sumoDefaultVariant();
        run = await sumoRun(manifest, { variant, seed, purpose, ...(fixtures ? {} : { channels: site.channels }) });
      }
      writeFileSync(recordPath(runs, engine, clip, seed), JSON.stringify(run));
      done += 1;
    }
  }
  process.stdout.write(`${JSON.stringify({ done: true, engine, written: done })}\n`);
  return 0;
}

function analyseCommand(argv) {
  const dir = resolve(flag(argv, "--dir"));
  const out = resolve(flag(argv, "--out"));
  const protocolV2 = loadLockedProtocolV2();
  const plan = planOf(protocolV2);
  const suites = (flag(argv, "--suites") ?? "A06,A04,A05").split(",");
  const labelledSuites = (flag(argv, "--labelled") ?? "A06").split(",");
  const seeds = flag(argv, "--seeds") ? flag(argv, "--seeds").split(",").map(Number) : AMIT_SEEDS;
  const protocol = loadLockedProtocol();
  const experiment = loadExperiment("E3", { protocol });
  const units = protocol.experiments.E3.contrast_resampling.units;
  const prepared = JSON.parse(readFileSync(join(dir, "prepared.json"), "utf8"));
  const runsDir = join(dir, "runs");
  const deltas = Object.fromEntries(PRIMARY.map(metric => { try { return [metric, requireDelta(protocol, "amit", metric)]; } catch { return [metric, null]; } }));
  const result = { seeds, deltas, suites: {} };
  for (const suite of suites) {
    const clips = plan.suites[suite] ?? suite.split("+");
    const scorable = clips.filter(clip => prepared[clip]?.scorable);
    const notScorable = clips.filter(clip => !prepared[clip]?.scorable).map(clip => ({ clip, status: "insufficient_data (not scorable)", stage: prepared[clip]?.stage ?? "not prepared", error: prepared[clip]?.error ?? null }));
    const entry = { labelled: labelledSuites.includes(suite), clips_scorable: scorable, clips_not_scorable: notScorable };
    if (!scorable.length) { entry.status = "insufficient_data: no clip of the suite could be built"; result.suites[suite] = entry; continue; }
    const fields = scorable.map(clip => JSON.parse(readFileSync(join(dir, "field", `${clip}.json`), "utf8")));
    const runs = Object.fromEntries(ENGINES.map(engine => [engine, new Map(scorable.map(clip => [clip, new Map(seeds.map(seed => [seed, readRecord(recordPath(runsDir, engine, clip, seed))]))]))]));
    const rows = suiteContrast({ fields, runs, protocol, experiment, units, labelled: entry.labelled });
    Object.assign(entry, { contrast: rows, label_counts: entry.labelled ? labelCounts(rows) : null,
      g4_aligned_terms: Object.fromEntries(ENGINES.map(engine => [engine, suiteTerms({ fields, runs, engine })])),
      per_clip_primary_errors: perClipErrors({ fields, runs, units }), collisions_all_seeds: suiteCollisions({ fields, runs }) });
    result.suites[suite] = entry;
  }
  const provenance = { node: process.version, protocol_v2_sha256: hash(join(resolve(fileURLToPath(new URL("../..", import.meta.url))), "research/fixtures/g15/protocol-v2.json")),
    protocol_v1_sha256: protocolSha256(), frozen_params_sha256: hash(FROZEN_PATH), junction_core_cli_sha256: process.env.JUNCTION_CORE_CLI ? hash(process.env.JUNCTION_CORE_CLI) : null,
    run_records: runRecordsHash(runsDir),
    note: "run records and field runs are untracked scratch; only aggregates are committed" };
  writeJson(out, { schema: "v09-t23-amit-holdout-v1", provenance, ...result });
  process.stdout.write(`${JSON.stringify({ written: out, labels: Object.fromEntries(Object.entries(result.suites).map(([s, e]) => [s, e.label_counts ?? e.status])) })}\n`);
  return 0;
}

export async function main(argv) {
  const [command, ...rest] = argv;
  if (command === "amit-prepare") return prepareCommand(rest);
  if (command === "amit-run") return runCommand(rest);
  if (command === "amit-analyse") return analyseCommand(rest);
  if (command === "ankeng-run") return ankengRunCommand(rest);
  if (command === "seattle") return seattleCommand(rest);
  if (command === "yingcai") return yingcaiCommand(rest);
  if (command === "ankeng-analyse") return ankengAnalyseCommand(rest);
  console.error("usage: node research/v09/holdout-run.mjs amit-prepare|amit-run|amit-analyse ... (see the file header)");
  return 2;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = await main(process.argv.slice(2));
