// One run of a custom-scenario experiment (UI-5): apply the run's parameter values to the scenario, compile it, write the package,
// run the C++ core on it and read the replay for the traffic measures. Same contract as runTarget in runner.mjs: it never rejects;
// problems become a status (failed, timeout, cancelled, interrupted) with the reason.
//
// C++ only. A missing core, a refused package or a crash fails the run with the core's own message; there is no JS fallback for this
// kind of target. The core is started the way builder/run-core.mjs starts it (`junction_core_cli <package dir> [--actions file]`),
// but through streamReplay of execute.mjs, so the run can be cancelled, the whole process group is killed on a timeout, and
// the lab's wrapper (a list, with the abort code) is honoured exactly as for the other C++ runs.
import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, rm, stat, writeFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";

import { writePackage } from "../builder/compile.mjs";
import { ROOT, inside } from "../core-args.mjs";
import { cppBinary, killTree, streamReplay } from "./execute.mjs";
import { MAX_METRICS, replayMetrics } from "./metrics.mjs";
import { countryOfReplay } from "./replay-country.mjs";
import { sha256File } from "./provenance.mjs";
import { analyzeReplayFile } from "./traffic-measures.mjs";
import { applyParameters, compileRun } from "./user-scenario.mjs";

const projectPath = path => (inside(ROOT, path) ? relative(ROOT, path).split(sep).join("/") : path);
const lastLine = text => String(text).split(/\r?\n/).filter(line => line.trim()).at(-1) ?? null;
const DEFAULT_TIMEOUT_MS = 600_000;

export async function runUserScenario(target, run, { workDir, timeoutMs = DEFAULT_TIMEOUT_MS, keepReplays = false, signal, wrapper = null, wrapperAbortCode = null } = {}) {
  const warnings = [];
  const result = { status: "done", error: null, warnings, metrics: [], outputs: [], command: null, replayCommand: null, nativeCore: null, engine: "cpp", scenario: null };
  const workRoot = join(workDir, "work", run.run_id);
  const replayPath = keepReplays ? join(workDir, "replays", `${run.run_id}-${target.id}.jsonl`) : join(workRoot, "replay.jsonl");

  let stopped = null;
  const children = new Set();
  const stop = reason => {
    if (stopped) return;
    stopped = reason;
    for (const child of children) killTree(child);
  };
  const track = child => {
    children.add(child);
    child.once("close", () => children.delete(child));
    if (stopped) killTree(child);
  };
  const timer = setTimeout(() => stop("timeout"), timeoutMs);
  const onAbort = () => stop("cancelled");
  if (signal?.aborted) stop("cancelled");
  else signal?.addEventListener("abort", onAbort, { once: true });
  const endProcessPhase = () => {
    clearTimeout(timer);
    signal?.removeEventListener("abort", onAbort);
  };

  try {
    if (stopped) return result;
    const compiled = compileRun(target, run.parameters ?? {});
    if (compiled.scenario_sha256) result.scenario = { scenario_sha256: compiled.scenario_sha256, package_sha256: null, hashes: null };
    if (!compiled.ok) {
      const issue = compiled.report.issues.find(row => row.level === "block");
      throw new Error(`編譯不過：${issue?.message ?? "未知原因"}${issue?.path ? `（${issue.path}）` : ""}`);
    }
    result.scenario = { scenario_sha256: compiled.scenario_sha256, package_sha256: compiled.package_sha256, hashes: compiled.hashes };
    if (compiled.report.summary.warn) warnings.push(`scenario-warnings:${compiled.report.summary.warn}`);

    const cli = cppBinary("cpp");
    if (!cli || !existsSync(cli)) throw new Error("找不到 C++ 核心（環境變數 JUNCTION_CORE_CLI 沒有設定或檔案不存在）；自訂場景只用 C++ 核心執行，不退回 JS");
    await mkdir(workRoot, { recursive: true });
    const packageDir = writePackage(join(workRoot, "package"), compiled.files);
    const args = [packageDir];
    if (compiled.files["actions.jsonl"]) args.push("--actions", join(packageDir, "actions.jsonl"));
    result.command = [cli, "<package>", ...(args.length > 1 ? ["--actions", "<package>/actions.jsonl"] : [])];

    let stderr = null;
    try {
      await streamReplay(args, replayPath, { executable: cli, wrapper, onChild: track, onStderr: chunk => { stderr = lastLine(chunk) ?? stderr; }, isCancelled: () => stopped !== null });
    } catch (error) {
      if (stopped) return result;
      const aborted = Boolean(wrapper) && wrapperAbortCode !== null && error.exitCode === wrapperAbortCode;
      const text = Number.isInteger(error.exitCode)
        ? `C++ 核心拒收或中止（結束代碼 ${error.exitCode}）：${stderr || error.message || "沒有錯誤訊息"}`
        : `C++ 核心無法執行：${error.message}`;
      throw Object.assign(new Error(aborted ? `被包裝指令中止：${text}` : text), { aborted });
    }
    endProcessPhase();
    if (stopped) return result;

    // Replay -> measures. The arrivals carry each vehicle's desired speed (for the delay); the ego, if any, is named by the scenario.
    const scenario = applyParameters(target.scenario, target, run.parameters ?? {});
    const analysis = await analyzeReplayFile(replayPath, { arrivals: compiled.demand, egoId: scenario.ego ? (scenario.ego.id ?? "ego") : null });
    if (analysis.skipped) warnings.push(`replay-lines-skipped:${analysis.skipped}`);
    let skipped = 0;
    const generic = await replayMetrics(replayPath, { onSkipped: count => { skipped += count; } });
    if (skipped && !analysis.skipped) warnings.push(`replay-lines-skipped:${skipped}`);
    result.metrics = [...analysis.measures.map(({ name, value, unit }) => ({ name, value, unit, source: "traffic" })), ...generic].slice(0, MAX_METRICS);

    result.country = await countryOfReplay(replayPath) ?? undefined;
    const [hash, info] = await Promise.all([sha256File(replayPath), stat(replayPath)]);
    result.outputs.push({ kind: "replay", path: keepReplays ? projectPath(replayPath) : null, sha256: hash, bytes: info.size, part: target.id, command: result.command });
    // The time series of the run, for the single-run chart: next to the records, not inside them.
    const seriesText = `${JSON.stringify(analysis.series)}\n`;
    await mkdir(join(workDir, "series"), { recursive: true });
    await writeFile(join(workDir, "series", `${run.run_id}.json`), seriesText);
    result.outputs.push({ kind: "result", path: null, sha256: createHash("sha256").update(seriesText).digest("hex"), bytes: Buffer.byteLength(seriesText), part: "traffic-series" });
  } catch (error) {
    result.status = "failed";
    result.error = error?.message ?? String(error);
    result.metrics = [];
    result.outputs = [];
    if (error?.aborted) {
      result.status = "interrupted";
      result.abortedBy = "wrapper";
    }
  } finally {
    endProcessPhase();
    if (stopped) {
      result.status = stopped;
      result.error = stopped === "timeout" ? `逾時（${timeoutMs / 1000} 秒）` : null;
      result.metrics = [];
      result.outputs = [];
    }
    result.warnings = [...new Set(warnings)];
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
  return result;
}
