// Reproduction check of a finished experiment.
//   node studio/lab/verify-experiment.mjs <experiment id> [--runs N] [--dir <experiments folder>]
// Reruns the first N finished runs of the experiment from its plan (same target, parameters and seed, replays kept) and compares
// each with its record: the SHA-256 of the replay when the record has one, otherwise every metric value. A kept replay file in
// the experiment folder is compared with the rerun byte by byte, so the first difference is named by byte and line. Exit code 0:
// identical; 1: a difference; 2: a bad call. The check never writes into the experiment folder.
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";

import { ROOT } from "../core-args.mjs";
import { labLimits, targetOfDesign } from "./targets.mjs";
import { coreCliInfo } from "./core-cli-info.mjs";
import { nativeCoreHash, sha256File, sourceFingerprint } from "./provenance.mjs";
import { EXPERIMENT_ID, readRuns, runTarget } from "./runner.mjs";

const CONTEXT = 60;

// Where two byte strings first part: { byte (0-based), line (1-based), first, second } with the text of that line in each, cut to
// about CONTEXT characters on each side of the difference when the line is long, or null when they are equal. A file that is a
// prefix of the other differs at the end of the shorter one.
export function firstDifference(a, b) {
  const limit = Math.min(a.length, b.length);
  let at = 0;
  while (at < limit && a[at] === b[at]) at++;
  if (at === a.length && at === b.length) return null;
  let line = 1;
  for (let i = 0; i < at; i++) if (a[i] === 0x0a) line++;
  const lineOf = bytes => {
    const start = at === 0 ? 0 : bytes.lastIndexOf(0x0a, at - 1) + 1;
    const end = bytes.indexOf(0x0a, at);
    // Decoded from the start of the line up to the difference, so the cut falls on the same character in both files.
    const head = bytes.subarray(start, Math.min(at, bytes.length)).toString("utf8");
    const tail = bytes.subarray(Math.min(at, bytes.length), end === -1 ? bytes.length : end).toString("utf8");
    return `${head.length > CONTEXT ? `…${head.slice(-CONTEXT)}` : head}${tail.length > CONTEXT ? `${tail.slice(0, CONTEXT)}…` : tail}`;
  };
  return { byte: at, line, first: lineOf(a), second: lineOf(b) };
}

const metricMap = record => new Map((record.metrics ?? []).map(metric => [metric.name, metric.value]));

function firstMetricDifference(stored, rerun) {
  const before = metricMap(stored);
  const after = metricMap(rerun);
  for (const [name, value] of before) {
    if (!after.has(name)) return { metric: name, stored: value, rerun: null };
    if (!Object.is(after.get(name), value)) return { metric: name, stored: value, rerun: after.get(name) };
  }
  for (const [name, value] of after) if (!before.has(name)) return { metric: name, stored: null, rerun: value };
  return null;
}

const replaysOf = record => (record.outputs ?? []).filter(output => output.kind === "replay");

async function readIfPresent(path) {
  try {
    return await readFile(path);
  } catch (error) {
    if (error.code === "ENOENT") return null;
    throw error;
  }
}

// A kept replay of a record: the path in the record (relative to the repository root) or, failing that, replays/<file name>.
async function storedReplay(base, output) {
  if (!output.path) return null;
  const candidates = [isAbsolute(output.path) ? output.path : resolve(ROOT, output.path), join(base, "replays", String(output.path).split(/[\\/]/).pop())];
  for (const path of candidates) {
    const bytes = await readIfPresent(path);
    if (bytes) return bytes;
  }
  return null;
}

// options.execute is runTarget unless a test supplies another; options.env gives the lab limits (a wrapper, for one).
export async function verifyExperiment({ dir, id, runs: count = 3, execute = runTarget, env = process.env } = {}) {
  if (!EXPERIMENT_ID.test(id ?? "")) throw new Error(`實驗編號格式不對：${id}`);
  if (!Number.isInteger(count) || count < 1) throw new Error("--runs 需為 1 以上的整數");
  const base = join(dir, id);
  const stored = await readIfPresent(join(base, "experiment.json"));
  if (!stored) throw new Error(`找不到實驗 ${id}（${base}）`);
  const experiment = JSON.parse(stored.toString("utf8"));
  // A custom scenario is rebuilt from the scenario file stored in the design: the rerun compiles it again.
  const target = targetOfDesign({ target: experiment.target, scenario: experiment.design?.scenario });
  if (!target) throw new Error(`找不到實驗目標 ${experiment.target?.kind}:${experiment.target?.id}`);
  const { runs: records } = await readRuns(join(base, "runs.jsonl"));
  const plan = new Map((experiment.plan ?? []).map(item => [item.run_id, item]));

  const notes = [];
  if (experiment.provenance?.git_dirty) notes.push("程式有未提交修改，無法由提交重現");
  const [source, native, cli] = await Promise.all([sourceFingerprint(ROOT).catch(() => null), nativeCoreHash().catch(() => null), coreCliInfo(env).catch(() => null)]);
  const recorded = experiment.provenance ?? {};
  if (source?.sha256 && recorded.source_sha256 && source.sha256 !== recorded.source_sha256) notes.push("模擬程式碼與實驗時不同（source_sha256 不一致），結果可能因程式變動而不同");
  if ((native ?? null) !== (recorded.native_core_sha256 ?? null)) notes.push("原生核心與實驗時不同");
  if ((cli?.sha256 ?? null) !== (recorded.core_cli_sha256 ?? null)) notes.push("C++ 核心 CLI 與實驗時不同");

  const chosen = records.filter(record => record.status === "done").sort((a, b) => (a.run_id < b.run_id ? -1 : 1)).slice(0, count);
  if (!chosen.length) throw new Error("實驗沒有已完成的執行可以驗證");
  const { wrapper, wrapperAbortCode } = labLimits(env);
  const checked = [];
  let first = null;
  for (const record of chosen) {
    const planned = plan.get(record.run_id);
    const run = { run_id: record.run_id, design_point: record.design_point, replicate: record.replicate, rerun: record.rerun,
      seed: record.seed, parameters: planned?.parameters ?? record.parameters };
    const work = await mkdtemp(join(tmpdir(), "verify-experiment-"));
    let outcome;
    try {
      const result = await execute(target, run, { workDir: work, keepReplays: true, durationS: experiment.settings?.durationS,
        timeoutMs: (experiment.settings?.timeoutS ?? 600) * 1000, wrapper, wrapperAbortCode });
      outcome = await compareRun({ base, record, result });
    } finally {
      await rm(work, { recursive: true, force: true });
    }
    checked.push({ run_id: record.run_id, status: outcome.same ? "same" : "different", compared: outcome.compared });
    if (!outcome.same && !first) first = { run_id: record.run_id, ...outcome.difference };
  }
  return { ok: first === null, id, checked, first, notes };
}

async function compareRun({ base, record, result }) {
  const run = record.run_id;
  if (result.status !== "done") {
    return { same: false, compared: "rerun", difference: { message: `${run}：重跑沒有完成（${result.status}${result.error ? `：${result.error}` : ""}）` } };
  }
  // A custom scenario's compile is part of the run: the same parameters must give the same scenario and package hashes.
  const recorded = record.provenance ?? {};
  if (recorded.package_sha256 !== undefined) {
    for (const key of ["scenario_sha256", "package_sha256"]) {
      if ((recorded[key] ?? null) !== (result.scenario?.[key] ?? null)) {
        return { same: false, compared: "compile", difference: { stored: recorded[key] ?? null, rerun: result.scenario?.[key] ?? null,
          message: `${run}：重新編譯的${key === "scenario_sha256" ? "場景" : "套件"}雜湊不同（紀錄 ${recorded[key] ?? "無"}，重跑 ${result.scenario?.[key] ?? "無"}）` } };
      }
    }
  }
  const recordReplays = replaysOf(record);
  if (!recordReplays.length) {
    const difference = firstMetricDifference(record, result);
    if (!difference) return { same: true, compared: "metrics" };
    return { same: false, compared: "metrics", difference: { ...difference,
      message: `${run}：量測值 ${difference.metric} 不同（紀錄 ${difference.stored}，重跑 ${difference.rerun}）` } };
  }
  const rerunReplays = replaysOf(result);
  for (const output of recordReplays) {
    const again = rerunReplays.find(item => (item.part ?? null) === (output.part ?? null)) ?? rerunReplays[recordReplays.indexOf(output)];
    if (!again) return { same: false, compared: "replay", difference: { message: `${run}：重跑沒有產生重播 ${output.part ?? ""}` } };
    const kept = await storedReplay(base, output);
    const rerunBytes = await readIfPresent(isAbsolute(again.path ?? "") ? again.path : resolve(ROOT, again.path ?? ""));
    // The kept file, when there is one, must still be what the record hashed; it is then what the rerun is compared with.
    if (kept) {
      const keptHash = createHash("sha256").update(kept).digest("hex");
      if (keptHash !== output.sha256 || again.sha256 !== output.sha256) {
        const where = rerunBytes ? firstDifference(kept, rerunBytes) : null;
        const reason = keptHash !== output.sha256 ? "實驗資料夾中的重播檔與紀錄的雜湊不符" : "重跑的重播與保留的重播不同";
        return { same: false, compared: "replay", difference: { ...(where ?? {}), stored: where?.first, rerun: where?.second,
          message: `${run}：${reason}${where ? `，第一個不同處在第 ${where.line} 行（位元組 ${where.byte}）：保留 ${where.first}｜重跑 ${where.second}` : ""}` } };
      }
    } else if (again.sha256 !== output.sha256) {
      return { same: false, compared: "replay", difference: { stored: output.sha256, rerun: again.sha256,
        message: `${run}：重播雜湊不同（紀錄 ${output.sha256}，重跑 ${again.sha256}）；沒有保留的重播檔可定位差異` } };
    }
  }
  return { same: true, compared: "replay" };
}

async function main(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: { runs: { type: "string", default: "3" }, dir: { type: "string" } } });
  } catch (error) {
    console.error(error.message);
    return 2;
  }
  const [id] = parsed.positionals;
  if (!id || parsed.positionals.length > 1) {
    console.error("用法：node studio/lab/verify-experiment.mjs <實驗編號> [--runs N] [--dir <實驗資料夾>]");
    return 2;
  }
  const dir = resolve(parsed.values.dir ?? process.env.JUNCTION_EXPERIMENTS_DIR ?? join(ROOT, "studio", "experiments"));
  const count = /^\d+$/.test(parsed.values.runs) ? Number(parsed.values.runs) : NaN;
  try {
    await stat(join(dir, id));
    const result = await verifyExperiment({ dir, id, runs: count });
    for (const note of result.notes) console.log(`注意：${note}`);
    for (const item of result.checked) console.log(`${item.run_id}：${item.status === "same" ? "一致" : "不同"}（比對${{ replay: "重播", metrics: "量測值", rerun: "重跑", compile: "編譯雜湊" }[item.compared]}）`);
    if (result.ok) console.log(`完全一致（重跑 ${result.checked.length} 次）`);
    else console.log(`第一個不同處：${result.first.message}`);
    return result.ok ? 0 : 1;
  } catch (error) {
    console.error(error.message);
    return 2;
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) process.exitCode = await main(process.argv.slice(2));
