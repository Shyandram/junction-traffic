// Experiment runner: executes the runs of an expanded design in child processes (bounded pool, per-run timeout,
// cancel), appends one junction-result-v1 record per run to runs.jsonl, and summarises points with replicate
// statistics. Experiments that were running when the server stopped are marked "interrupted" on the next start.
import { createHash, randomBytes } from "node:crypto";
import { once } from "node:events";
import { createReadStream, createWriteStream } from "node:fs";
import { appendFile, mkdir, open, readdir, readFile, rename, rm, stat, writeFile } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { createInterface } from "node:readline";
import { finished } from "node:stream/promises";

import { findEntry } from "../catalog.mjs";
import { ROOT, buildArgs, inside, withArgs } from "../core-args.mjs";
import { executeCore, killTree, runNode, waitExit } from "./execute.mjs";
import { MAX_METRICS, flattenNumeric, lastJson, readResultMetrics, replayMetrics, tagMetrics } from "./metrics.mjs";
import { coreCliInfo } from "./core-cli-info.mjs";
import { environment, gitInfo, nativeCoreHash, sha256File, sourceFingerprint } from "./provenance.mjs";
import { buildExport, buildRepro } from "./repro.mjs";
import { buildResult } from "./result.mjs";
import { distinctVersions, pairedDifferences, summarizePoint } from "./stats.mjs";
import { DEFAULTS, MAX_RUNS, expandDesign, labLimits, targetOfDesign } from "./targets.mjs";
import { runSandboxOnCore } from "./sandbox-core-run.mjs";
import { countryOfReplay } from "./replay-country.mjs";
import { runUserScenario } from "./user-scenario-run.mjs";

export const EXPERIMENT_SCHEMA = "junction-experiment-v1";
export const EXPERIMENT_ID = /^exp-\d{8}-\d{4}-[0-9a-f]{4}$/;
export const SANDBOX_CLI = "studio/lab/sandbox-run.mjs";
// Export JSON larger than this is skipped: parsing it would block the server and its numbers are bulk data.
const EXPORT_JSON_LIMIT = 32 * 1024 * 1024;
const RUN_STATUSES = ["done", "failed", "timeout", "cancelled", "interrupted"];
// Why unfinished runs stop (ruling R15): a user cancel, or the server shutting down (or found stopped on restart).
const STOP_REASONS = ["cancelled", "interrupted"];
const INTERRUPTED_ERROR = "伺服器重新啟動時中斷";
// Count metrics that adapters emit only when the event occurred (ruling R6); absent means zero at aggregation.
const COUNT_PREFIXES = ["events.", "agents.seen.", "rider."];
const ZERO_FILL_SOURCES = ["replay", "sandbox"];
const RUN_COLUMNS = ["run_id", "design_point", "replicate", "rerun", "seed", "status"];
// Ruling R16: every row names the code version it ran on, so a pooled CSV can be split by version.
const CSV_FIXED = [...RUN_COLUMNS, "source_sha256", "native_core_sha256", "core_cli_sha256", "error", "warnings"];
const csvFixedValue = (run, key) => {
  if (key === "source_sha256" || key === "native_core_sha256" || key === "core_cli_sha256") return run.provenance?.[key];
  if (key === "warnings") return Array.isArray(run.warnings) ? run.warnings.join(";") : run.warnings;
  return run[key];
};
// Sources whose numbers are whatever the program printed, so they may echo its inputs (ruling R9).
const ECHO_SOURCES = ["stdout-json", "export-json"];
// Finished experiments whose records stay in memory after a get(); running ones always do.
const RECORD_CACHE = 4;

const httpError = (status, message) => Object.assign(new Error(message), { status });
const lastLine = text => String(text).split(/\r?\n/).filter(line => line.trim()).at(-1) ?? null;
const projectPath = path => (inside(ROOT, path) ? relative(ROOT, path).split(sep).join("/") : path);
const unique = list => [...new Set(list)];

// --- runTarget ---------------------------------------------------------------------------------------

// Relative paths (from the export root) of the files a manifest names: scenario inputs such as map.json and
// signals.json, which hold geometry and plans rather than results.
async function manifestInputs(exportDir, manifest) {
  const inputs = new Set();
  let doc;
  try { doc = JSON.parse(await readFile(join(exportDir, manifest), "utf8")); } catch { return inputs; }
  const base = dirname(join(exportDir, manifest));
  const visit = value => {
    if (typeof value === "string") {
      if (value.endsWith(".json")) inputs.add(relative(exportDir, resolve(base, value)).split(sep).join("/"));
    } else if (value && typeof value === "object") for (const item of Object.values(value)) visit(item);
  };
  visit(doc);
  return inputs;
}

// The *.json result files of an export directory, flattened, with names prefixed by the file's relative path
// without extension (e.g. "comparison.runs.capacity=1.completed"). Manifests, the files they name as scenario
// inputs, and Studio's own records are skipped.
export async function exportJsonMetrics(exportDir) {
  const warnings = [];
  const metrics = [];
  const found = [];
  async function walk(dir, depth) {
    if (depth > 8) return;
    let entries;
    try { entries = await readdir(dir, { withFileTypes: true }); } catch { return; }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.isDirectory()) await walk(path, depth + 1);
      else if (entry.isFile() && entry.name.endsWith(".json")) found.push(relative(exportDir, path).split(sep).join("/"));
    }
  }
  await walk(exportDir, 0);
  const manifests = found.filter(file => file.split("/").at(-1) === "manifest.json");
  const inputs = new Set();
  for (const manifest of manifests) for (const input of await manifestInputs(exportDir, manifest)) inputs.add(input);
  const files = found.filter(file => !manifests.includes(file) && !inputs.has(file) && file.split("/").at(-1) !== "studio-run.json").sort();
  for (const file of files) {
    const path = join(exportDir, file);
    try {
      if ((await stat(path)).size > EXPORT_JSON_LIMIT) {
        warnings.push("export-json-too-large");
        continue;
      }
      const { metrics: flat, truncated } = flattenNumeric(JSON.parse(await readFile(path, "utf8")));
      if (truncated) warnings.push("metrics-truncated");
      const prefix = file.replace(/\.json$/, "");
      metrics.push(...tagMetrics(flat.map(m => ({ ...m, name: `${prefix}.${m.name}` })), "export-json"));
    } catch {
      warnings.push("metrics-parse-error");
    }
  }
  return { metrics, warnings };
}

// Keep the first metric of each name (sources are listed most trustworthy first) and at most MAX_METRICS.
function finishMetrics(list, warnings) {
  const seen = new Set();
  const out = [];
  for (const metric of list) {
    if (seen.has(metric.name)) {
      warnings.push("metrics-duplicate");
      continue;
    }
    seen.add(metric.name);
    out.push(metric);
  }
  if (out.length > MAX_METRICS) {
    warnings.push("metrics-truncated");
    out.length = MAX_METRICS;
  }
  return out;
}

async function fileOutput(path, keep, extra = {}) {
  const [sha256, info] = await Promise.all([sha256File(path), stat(path)]);
  return { kind: "replay", path: keep ? projectPath(path) : null, sha256, bytes: info.size, ...extra };
}

function stdoutOutput(text) {
  const buffer = Buffer.from(text, "utf8");
  return { kind: "stdout", path: null, sha256: createHash("sha256").update(buffer).digest("hex"), bytes: buffer.length };
}

// Executes one run. `target` is a targets.mjs target; a core target may carry its catalog `entry` (tests use stub
// entries), otherwise it is looked up by id. Never rejects: problems become a failed status or a warning.
export async function runTarget(target, run, { workDir, timeoutMs = DEFAULTS.timeoutS * 1000, keepReplays = false,
  durationS = DEFAULTS.durationS, signal, wrapper = null, wrapperAbortCode = null, engine = "core" } = {}) {
  // A custom scenario compiles per run and runs on the C++ core only (user-scenario-run.mjs).
  if (target.kind === "user-scenario") return runUserScenario(target, run, { workDir, timeoutMs, keepReplays, signal, wrapper, wrapperAbortCode });
  const warnings = [];
  const workRoot = join(workDir, "work", run.run_id);
  const replayDir = join(workDir, "replays");
  const result = { status: "done", error: null, warnings, metrics: [], outputs: [], command: null, replayCommand: null, nativeCore: null };
  // A child that ends with the wrapper's abort code was stopped by the wrapper (e.g. a temperature monitor): the run is
  // interrupted, with the reason, and is never retried unwrapped or on another engine.
  const wrapperAborted = error => Boolean(wrapper) && wrapperAbortCode !== null && error?.exitCode === wrapperAbortCode;

  // The stop flag decides the status: a killed report exits nonzero and a killed stream returns early, and
  // neither may read as failed or done.
  let stopped = null;
  const children = new Set();
  const stop = reason => {
    if (stopped) return;
    stopped = reason;
    // The whole process group: a core's own children must not outlive the run.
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

  const replays = [];
  let stdout = "";
  let entry = null;
  let resultPath = null;
  let exportDir = null;
  let sandboxReplay = null;
  let sandboxOnCore = false;
  try {
    try {
      result.nativeCore = await nativeCoreHash();
    } catch (error) {
      warnings.push(`native-core-hash-failed: ${error.message}`);
    }
    if (stopped) return result;
    if (target.kind === "sandbox" && engine !== "js") {
      // v0.6 T13 (U2): the sandbox runs on the C++ core; `engine: "js"` below is internal, for G29 and tests only.
      sandboxOnCore = true;
      const { durationS: runDuration = durationS, ...settings } = run.parameters ?? {};
      await mkdir(workRoot, { recursive: true });
      const replayPath = keepReplays ? join(replayDir, `${run.run_id}-${target.id}.jsonl`) : join(workRoot, "replay.jsonl");
      const core = await runSandboxOnCore({ scenario: target.id, settings, durationS: runDuration, workRoot, replayPath, wrapper, wrapperAbortCode,
        onChild: track, isCancelled: () => stopped !== null, warnings });
      endProcessPhase();
      if (stopped) return result;
      result.command = core.command;
      replays.push({ path: replayPath, part: target.id, args: core.command, engine: "cpp" });
      result.metrics = finishMetrics(core.metrics, warnings);
    } else if (target.kind === "sandbox") {
      // Ruling R4: the duration goes to --duration, not into the scenario settings.
      const { durationS: runDuration = durationS, ...settings } = run.parameters ?? {};
      resultPath = join(workRoot, "result.json");
      const replayPath = keepReplays ? join(replayDir, `${run.run_id}-${target.id}.jsonl`) : null;
      sandboxReplay = replayPath;
      const argv = [SANDBOX_CLI, "--scenario", target.id, "--settings", JSON.stringify(settings), "--duration", String(runDuration),
        "--result-json", resultPath, ...(replayPath ? ["--replay", replayPath] : [])];
      result.command = ["node", ...argv];
      await mkdir(workRoot, { recursive: true });
      let stderr = null;
      const child = runNode(argv, { wrapper, onStderr: chunk => { stderr = lastLine(chunk) ?? stderr; } });
      track(child);
      const { code, error } = await waitExit(child);
      endProcessPhase();
      if (stopped) return result;
      if (error) throw error;
      if (code !== 0) throw Object.assign(new Error(stderr || `程序結束代碼 ${code}`), { exitCode: code });
      if (replayPath) replays.push({ path: replayPath, part: target.id, args: argv });
      // The file says "sandbox" but the strict reader tags everything result-json.
      result.metrics = finishMetrics((await readResultMetrics(resultPath)).map(m => ({ ...m, source: "sandbox" })), warnings);
    } else {
      entry = target.entry ?? findEntry(target.id);
      if (!entry) throw new Error(`找不到核心條目 ${target.id}`);
      const sources = target.metricSources ?? [];
      let args = await buildArgs(entry, run.parameters ?? {});
      if (sources.includes("result-json")) {
        resultPath = join(workRoot, "result.json");
        args = withArgs(args, ["--result-json", resultPath]);
      }
      await mkdir(workRoot, { recursive: true });
      // A file left by an earlier attempt of this run must never be read as this run's result.
      if (resultPath) await rm(resultPath, { force: true });
      exportDir = entry.kind === "package" ? join(workRoot, "export") : null;
      if (entry.kind === "package") {
        result.command = ["node", entry.script, ...withArgs(args, [entry.exportFlag ?? "--export", exportDir])];
      } else result.command = ["node", ...(entry.script ? [entry.script, ...args] : args)];
      let failure = null;
      try {
        const out = await executeCore({
          entry, args, exportDir,
          replayPath: part => join(replayDir, `${run.run_id}-${part.replace(/[^A-Za-z0-9._-]/g, "_")}.jsonl`),
          onChild: track, onReplay: replay => replays.push(replay), isCancelled: () => stopped !== null,
          wrapper, wrapperAbortCode,
          // The engine switch is never silent: the run records why the C++ core was not used.
          onFallback: reason => warnings.push(`engine-fallback-js: ${reason}`),
        });
        stdout = out.stdout;
      } catch (error) {
        failure = error;
        if (typeof error.stdout === "string") stdout = error.stdout;
      }
      endProcessPhase();
      if (replays.length === 1) result.replayCommand = entry.kind === "package" ? [...(replays[0].engine === "cpp" ? [] : ["node"]), ...replays[0].args] : null;
      if (stopped) return result;
      if (failure) throw failure;
      result.metrics = await collectCoreMetrics({ entry, sources, stdout, replays, resultPath, exportDir,
        parameters: run.parameters, warnings });
      if (sources.includes("stdout-json")) result.outputs.push(stdoutOutput(stdout));
    }
  } catch (error) {
    result.status = "failed";
    result.error = error?.message ?? String(error);
    result.metrics = [];
    if (wrapperAborted(error)) {
      result.status = "interrupted";
      result.abortedBy = "wrapper";
      result.error = `被包裝指令中止：${result.error}`;
    }
  } finally {
    endProcessPhase();
    if (stopped) {
      result.status = stopped;
      result.error = stopped === "timeout" ? `逾時（${timeoutMs / 1000} 秒）` : null;
      result.metrics = [];
    }
    result.warnings = unique(warnings);
    // The engine that produced the replays: "cpp" only when every one came from the C++ core; reports and the sandbox are JS.
    result.engine = sandboxOnCore || (replays.length && replays.every(replay => replay.engine === "cpp")) ? "cpp" : "js";
    // Replays: hash every one that was published (even of a failed run), keep the file only when asked.
    for (const replay of replays) {
      try {
        const extra = { part: replay.part, ...(target.kind === "core" && { command: ["node", ...replay.args] }) };
        result.country ??= await countryOfReplay(replay.path) ?? undefined;
        result.outputs.push(await fileOutput(replay.path, keepReplays, extra));
      } catch { /* a stopped run may not have published it */ }
      if (!keepReplays) await rm(replay.path, { force: true }).catch(() => {});
    }
    // The sandbox writes its replay through a draft next to it; a killed run leaves the draft behind.
    if (sandboxReplay) await rm(`${sandboxReplay}.tmp`, { force: true }).catch(() => {});
    await rm(workRoot, { recursive: true, force: true }).catch(() => {});
  }
  return result;
}

// Last segment of a flattened name, without "[i]" suffixes or a "key=" prefix: "runs.capacity=1.seed" -> "seed".
function lastSegment(name) {
  const segment = name.slice(name.lastIndexOf(".") + 1).replace(/(\[\d+\])+$/, "");
  return segment.includes("=") ? segment.slice(segment.indexOf("=") + 1) : segment;
}

// A parameter value as the number a flattened metric would hold (booleans become 0/1, like flattenNumeric), or null.
function numericParameter(value) {
  if (typeof value === "number") return Number.isFinite(value) ? value : null;
  if (typeof value === "boolean") return value ? 1 : 0;
  if (typeof value === "string" && value.trim() !== "" && Number.isFinite(Number(value))) return Number(value);
  return null;
}

// Rulings R9/R18: a printed number named like a run parameter and equal to its value (report-capacity prints its
// "seed") is an echoed input, not an output; kept, it would differ between replicates and hide seed-insensitive
// results. A same-named number with another value is an output (a derived seed, a measured capacity) and is kept.
// Returns the kept metrics and the parameter keys whose echoes were dropped.
export function dropEchoedParameters(metrics, parameters) {
  const values = new Map();
  for (const [key, value] of Object.entries(parameters ?? {})) {
    const number = numericParameter(value);
    if (number !== null) values.set(key, number);
  }
  if (!values.size) return { metrics, dropped: [] };
  const dropped = new Set();
  const kept = metrics.filter(m => {
    if (!ECHO_SOURCES.includes(m.source)) return true;
    const key = lastSegment(m.name);
    if (!values.has(key) || !Object.is(values.get(key), m.value)) return true;
    dropped.add(key);
    return false;
  });
  return { metrics: kept, dropped: [...dropped] };
}

// Sources the core's own result file replaces: numbers scraped from what it printed or exported, with no units.
const SCRAPED_SOURCES = ["stdout-json", "export-json"];

async function collectCoreMetrics({ entry, sources, stdout, replays, resultPath, exportDir, parameters, warnings }) {
  const list = [];
  // Ruling G2-R2: the result file is read first. When it exists it replaces the scraped sources (their numbers are the
  // same report without units, and names that collide would only raise duplicates); the replay counters stay, since
  // they carry units and measure the streamed replay itself. No file (a core that ignores the flag) falls back to the
  // old extraction with a warning; a file that is there but malformed still fails the run (spec 5.3: never guess).
  let fromFile = false;
  if (sources.includes("result-json")) {
    if (await stat(resultPath).then(info => info.isFile(), () => false)) {
      list.push(...await readResultMetrics(resultPath));
      fromFile = true;
    } else warnings.push("result-json-missing");
  }
  for (const source of sources) {
    if (source === "result-json" || (fromFile && SCRAPED_SOURCES.includes(source))) continue;
    if (source === "stdout-json") {
      try {
        const doc = lastJson(stdout);
        if (doc === null) warnings.push("no-json-output");
        else {
          const { metrics, truncated } = flattenNumeric(doc);
          if (truncated) warnings.push("metrics-truncated");
          list.push(...tagMetrics(metrics, "stdout-json"));
        }
      } catch {
        warnings.push("metrics-parse-error");
      }
    } else if (source === "replay") {
      let skipped = 0;
      for (const replay of replays) {
        // Several replays (a package with several manifests) keep their names apart by the part label.
        const label = replays.length > 1 ? `${replay.part.startsWith(`${entry.id}-`) ? replay.part.slice(entry.id.length + 1) : replay.part}.` : "";
        try {
          const metrics = await replayMetrics(replay.path, { onSkipped: count => { skipped += count; } });
          list.push(...metrics.map(m => ({ ...m, name: `${label}${m.name}` })));
        } catch {
          warnings.push("metrics-parse-error");
        }
      }
      // The counts are over the lines that parsed, so they may be short.
      if (skipped) warnings.push(`replay-lines-skipped:${skipped}`);
    } else if (source === "export-json" && exportDir) {
      const { metrics, warnings: exportWarnings } = await exportJsonMetrics(exportDir);
      warnings.push(...exportWarnings);
      list.push(...metrics);
    }
  }
  const { metrics, dropped } = dropEchoedParameters(list, parameters);
  if (dropped.length) warnings.push(`echoed-parameter-dropped:${dropped.join(",")}`);
  return finishMetrics(metrics, warnings);
}

// --- aggregation -------------------------------------------------------------------------------------

// The part of a count metric's name before its count prefix ("" for unprefixed names, "<part>." for a package
// part), or null when the name is not a count metric.
function countScope(name) {
  for (const prefix of COUNT_PREFIXES) {
    if (name.startsWith(prefix)) return "";
    const at = name.indexOf(`.${prefix}`);
    if (at >= 0) return name.slice(0, at + 1);
  }
  return null;
}

// Ruling R6: a done run whose replay/sandbox metrics were read lacks a count metric only because the event never
// occurred, so it counts as 0. Applies to copies (reruns too, so reproducibility compares like with like).
export function zeroFill(runs) {
  const known = new Map(); // name -> source, for count metrics of zero-fill sources
  for (const run of runs) {
    for (const m of run.metrics ?? []) {
      if (ZERO_FILL_SOURCES.includes(m.source) && countScope(m.name) !== null && !known.has(m.name)) known.set(m.name, m.source);
    }
  }
  if (!known.size) return runs;
  return runs.map(run => {
    if (run.status !== "done") return run;
    const metrics = run.metrics ?? [];
    const have = new Set(metrics.map(m => m.name));
    const added = [];
    for (const [name, source] of known) {
      if (have.has(name)) continue;
      // The run must have read that source (and, for a package part, that part) at all.
      const scope = countScope(name);
      if (metrics.some(m => m.source === source && m.name.startsWith(scope))) added.push({ name, value: 0, unit: "count", source });
    }
    return added.length ? { ...run, metrics: [...metrics, ...added] } : run;
  });
}

const recordTargetOf = target => (target.kind === "core" ? { kind: "core", entry: target.id }
  : target.kind === "user-scenario" ? { kind: "user-scenario", scenario: target.id } : { kind: "sandbox", scenario: target.id });
const targetOfExperiment = experiment => {
  try {
    return targetOfDesign({ target: experiment.target, scenario: experiment.design?.scenario });
  } catch {
    return null;
  }
};

const byRunId = (a, b) => (a.run_id < b.run_id ? -1 : a.run_id > b.run_id ? 1 : 0);

// `baseline` is the control design point for paired differences (UI-1 task 4); it defaults to the one the design named. The
// result's `paired` is null without a control, and also when the control is not a design point of this experiment.
export function summarizeExperiment(experiment, runs, { baseline = experiment.design?.baseline ?? null } = {}) {
  const filled = zeroFill(runs ?? []);
  // Code versions (source and native core hash pairs) in first-seen order; more than one means the code changed.
  const groups = distinctVersions(filled);
  const metricNames = unique(filled.flatMap(r => (r.metrics ?? []).map(m => m.name))).sort();
  const points = (experiment.points ?? []).map(point => ({
    design_point: point.design_point, values: point.values,
    ...summarizePoint(filled.filter(r => r.design_point === point.design_point)),
  }));
  const pointIds = points.map(point => point.design_point);
  const paired = Number.isInteger(baseline) && pointIds.includes(baseline) ? pairedDifferences(filled, pointIds, baseline) : null;
  return { points, metricNames, sourceChanged: Boolean(experiment.sourceChanged) || groups.length > 1, groups, paired };
}

// The values of one metric per design point, one per finished run (reruns left out), in run order, with the same zero fill as the
// summary so the dots of a distribution plot are the runs that the table counts.
export function metricSeries(experiment, runs, name) {
  const filled = zeroFill(runs ?? []).filter(run => run.status === "done" && run.rerun !== 1).sort(byRunId);
  return (experiment.points ?? []).map(point => ({
    design_point: point.design_point,
    values: filled.filter(run => run.design_point === point.design_point)
      .map(run => ({ seed: run.seed ?? null, value: (run.metrics ?? []).find(m => m.name === name)?.value }))
      .filter(item => Number.isFinite(item.value)),
  }));
}

function csvField(value) {
  if (value === null || value === undefined) return "";
  const text = typeof value === "object" ? JSON.stringify(value) : String(value);
  return /[",\r\n]/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

// Parameter keys in design order (swept, then fixed), then the remaining parameters as the runs list them.
function parameterKeys(experiment, runs) {
  const design = experiment.design ?? {};
  const keys = [
    ...(Array.isArray(design.vary) ? design.vary.map(item => item?.key) : []),
    ...Object.keys(design.fixed && typeof design.fixed === "object" ? design.fixed : {}),
    ...runs.flatMap(run => Object.keys(run.parameters ?? {})),
  ];
  // A run-identity key (seed above all) is the run column of the same name, not a second column.
  return unique(keys.filter(key => typeof key === "string" && !RUN_COLUMNS.includes(key)));
}

// One CSV line (with its CRLF) at a time: a full experiment can be too large for one string.
function* csvLines(experiment, runs) {
  const filled = zeroFill([...(runs ?? [])].sort(byRunId));
  const params = parameterKeys(experiment, filled);
  // A parameter or metric can share a name with a fixed column (or a metric with a parameter); its column is then
  // marked so headers stay unique.
  const metricNames = unique(filled.flatMap(r => (r.metrics ?? []).map(m => m.name))).sort();
  const paramHeaders = params.map(key => (CSV_FIXED.includes(key) ? `param:${key}` : key));
  const taken = new Set([...CSV_FIXED, ...params, ...paramHeaders]);
  const header = [...CSV_FIXED, ...paramHeaders, ...metricNames.map(name => (taken.has(name) ? `metric:${name}` : name))];
  yield `${header.map(csvField).join(",")}\r\n`;
  for (const run of filled) {
    const values = new Map((run.metrics ?? []).map(m => [m.name, m.value]));
    yield `${[
      ...CSV_FIXED.map(key => csvFixedValue(run, key)),
      ...params.map(key => run.parameters?.[key]),
      ...metricNames.map(name => values.get(name)),
    ].map(csvField).join(",")}\r\n`;
  }
}

export function toCsv(experiment, runs) {
  return [...csvLines(experiment, runs)].join("");
}

// Streams the CSV to a draft and renames it into place.
export async function writeCsv(path, experiment, runs) {
  const draft = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  const out = createWriteStream(draft);
  const done = finished(out);
  done.catch(() => {}); // awaited below; this only keeps an early error from going unhandled
  try {
    // events.once removes both of its listeners when either fires, so the waits do not pile up error listeners.
    for (const line of csvLines(experiment, runs)) {
      if (!out.write(line)) await once(out, "drain");
    }
    out.end();
    await done;
    await rename(draft, path);
  } catch (error) {
    out.destroy();
    await rm(draft, { force: true });
    throw error;
  }
}

// --- ExperimentRunner --------------------------------------------------------------------------------

async function writeAtomic(path, text) {
  const draft = `${path}.${process.pid}.${randomBytes(4).toString("hex")}.tmp`;
  await writeFile(draft, text);
  await rename(draft, path);
}

// Records of runs.jsonl, read line by line (a whole file can exceed the maximum string length). An unparsable
// last line is the torn tail of an append cut short by a crash and is skipped; an unparsable line before another
// record is corruption and is counted in corruptLines.
export async function readRuns(path) {
  const runs = [];
  let bad = 0;
  let lastBad = false;
  const input = createReadStream(path, { encoding: "utf8" });
  const opened = new Promise((resolveOpen, reject) => {
    input.once("open", resolveOpen);
    input.once("error", reject);
  });
  try {
    await opened;
  } catch (error) {
    if (error.code === "ENOENT") return { runs, corruptLines: 0 };
    throw error;
  }
  for await (const line of createInterface({ input, crlfDelay: Infinity })) {
    if (!line.trim()) continue;
    try {
      runs.push(JSON.parse(line));
      lastBad = false;
    } catch {
      bad++;
      lastBad = true;
    }
  }
  return { runs, corruptLines: bad - (lastBad ? 1 : 0) };
}

function tally(runs) {
  const counts = Object.fromEntries(RUN_STATUSES.map(status => [status, 0]));
  let wall = 0;
  for (const run of runs) {
    if (run.status in counts) counts[run.status]++;
    if (run.status === "done" && Number.isFinite(run.wall_s)) wall += run.wall_s;
  }
  return { counts, finished: runs.length, wall };
}

// The smallest valid record of a run, used when the full one cannot be built or serialised, so every run still
// has exactly one record.
function fallbackRecord(fields, error) {
  const message = `無法建立執行紀錄：${error?.message ?? error}`;
  let parameters = {};
  try { parameters = JSON.parse(JSON.stringify(fields.parameters ?? {})); } catch { /* keep {} */ }
  return buildResult({
    experimentId: fields.experimentId, runId: fields.runId, designPoint: fields.designPoint, replicate: fields.replicate,
    rerun: fields.rerun, target: fields.target, parameters, seed: Number.isFinite(fields.seed) ? fields.seed : null,
    status: "failed", error: message, startedAt: fields.startedAt, endedAt: fields.endedAt ?? fields.startedAt,
    provenance: {
      git_commit: fields.provenance?.git_commit ?? null, git_dirty: fields.provenance?.git_dirty ?? null,
      source_sha256: typeof fields.provenance?.source_sha256 === "string" ? fields.provenance.source_sha256 : null,
    },
  });
}

// A crash can cut the last append to runs.jsonl short, and a new line must not be glued to that fragment: an
// unparsable tail (readRuns already skipped it) is cut off, a complete one only lacks its newline.
async function repairTail(path) {
  let handle;
  try {
    handle = await open(path, "r+");
  } catch (error) {
    if (error.code === "ENOENT") return;
    throw error;
  }
  try {
    const { size } = await handle.stat();
    const chunk = Buffer.alloc(64 * 1024);
    let lastNewline = -1;
    for (let end = size; end > 0 && lastNewline < 0;) {
      const start = Math.max(0, end - chunk.length);
      const { bytesRead } = await handle.read(chunk, 0, end - start, start);
      const at = chunk.subarray(0, bytesRead).lastIndexOf(0x0a);
      if (at >= 0) lastNewline = start + at;
      end = start;
    }
    const tailStart = lastNewline + 1;
    if (tailStart >= size) return;
    const tail = Buffer.alloc(size - tailStart);
    await handle.read(tail, 0, tail.length, tailStart);
    let complete = true;
    try { JSON.parse(tail.toString("utf8")); } catch { complete = false; }
    if (complete) await handle.write("\n", size);
    else await handle.truncate(tailStart);
  } finally {
    await handle.close();
  }
}

function stampId(date) {
  const iso = date.toISOString();
  return `exp-${iso.slice(0, 4)}${iso.slice(5, 7)}${iso.slice(8, 10)}-${iso.slice(11, 13)}${iso.slice(14, 16)}`;
}

export class ExperimentRunner {
  #root;
  #dir;
  #execute;
  #fingerprint;
  #git;
  #nativeCore;
  #coreCli;
  #now;
  #log;
  #env;
  #scenarios;
  #experiments = new Map(); // id -> state
  #cached = []; // ids of finished experiments whose records are in memory, most recent first

  constructor({ root = ROOT, dir, execute = runTarget, fingerprint = sourceFingerprint, git = gitInfo,
    nativeCore = nativeCoreHash, coreCli = null, now = () => new Date(), log = message => console.error(message), env = process.env, scenarios = null } = {}) {
    if (!dir) throw new Error("ExperimentRunner needs a dir");
    this.#root = root;
    this.#dir = dir;
    this.#execute = execute;
    this.#fingerprint = fingerprint;
    this.#git = git;
    this.#nativeCore = nativeCore;
    this.#coreCli = coreCli ?? (() => coreCliInfo(env));
    this.#now = now;
    this.#log = log;
    this.#env = env;
    // Where a custom scenario named by id comes from (scenario-source.mjs); a design may also carry the scenario itself.
    this.#scenarios = scenarios;
  }

  #state(id) {
    const state = typeof id === "string" && EXPERIMENT_ID.test(id) ? this.#experiments.get(id) : null;
    if (!state) throw httpError(404, `找不到實驗 ${id}。`);
    return state;
  }

  #paths(id) {
    const base = join(this.#dir, id);
    return { base, experiment: join(base, "experiment.json"), runs: join(base, "runs.jsonl"), csv: join(base, "results.csv"),
      repro: join(base, "repro.json") };
  }

  // File writes of one experiment run one at a time, so appends never interleave and experiment.json never races.
  #io(state, work) {
    const next = state.io.then(work);
    state.io = next.catch(error => this.#log(`實驗 ${state.experiment.id} 寫檔失敗：${error.message}`));
    return next;
  }

  #summary(state) {
    const { experiment, counts, finished, wall } = state;
    return {
      id: experiment.id, target: experiment.target, label: experiment.label, status: experiment.status,
      created: experiment.created, total: experiment.total, finished, counts: { ...counts },
      sourceChanged: Boolean(experiment.sourceChanged), avgWallS: counts.done ? wall / counts.done : null,
      // Set when results could not be written to disk; the records in memory and the counts are still complete.
      writeError: experiment.writeError ?? null, csvError: experiment.csvError ?? null,
    };
  }

  #newState(experiment, runs, active, corruptLines = 0) {
    return { experiment, ...tally(runs ?? []), io: Promise.resolve(), active, runs, loading: null, sorted: null,
      summary: null, corruptLines };
  }

  #saveExperiment(state) {
    const { experiment } = state;
    return this.#io(state, () => writeAtomic(this.#paths(experiment.id).experiment, `${JSON.stringify(experiment, null, 2)}\n`));
  }

  // Keep the records of the few finished experiments viewed last; reload the rest from disk when asked.
  #touch(id) {
    this.#cached = [id, ...this.#cached.filter(other => other !== id)];
    for (const old of this.#cached.splice(RECORD_CACHE)) {
      const state = this.#experiments.get(old);
      if (state && !state.active) Object.assign(state, { runs: null, sorted: null, summary: null });
    }
  }

  async #records(state) {
    if (!state.active) this.#touch(state.experiment.id);
    if (state.runs) return state.runs;
    state.loading ??= (async () => {
      try {
        await state.io;
        const { runs, corruptLines } = await readRuns(this.#paths(state.experiment.id).runs);
        Object.assign(state, { runs, corruptLines, sorted: null, summary: null });
        return runs;
      } finally {
        state.loading = null;
      }
    })();
    return state.loading;
  }

  async loadExisting() {
    await mkdir(this.#dir, { recursive: true });
    for (const name of await readdir(this.#dir)) {
      if (!EXPERIMENT_ID.test(name) || this.#experiments.has(name)) continue;
      // One unreadable folder must not hide the others.
      try {
        await this.#loadOne(name);
      } catch (error) {
        this.#log(`無法載入實驗 ${name}：${error.message}`);
      }
    }
    return this.list();
  }

  async #loadOne(name) {
    const paths = this.#paths(name);
    let text;
    try {
      text = await readFile(paths.experiment, "utf8");
    } catch (error) {
      if (error.code === "ENOENT") return; // a folder whose record was never written
      throw error;
    }
    const experiment = JSON.parse(text);
    if (experiment?.id !== name) throw new Error("experiment.json 的 id 與資料夾不符");
    const { runs, corruptLines } = await readRuns(paths.runs);
    if (corruptLines) this.#log(`實驗 ${name} 的 runs.jsonl 有 ${corruptLines} 行無法解析`);
    // The server stopped mid-experiment: keep what finished and record every planned run that has no record as
    // interrupted, so the counts add up to the total (ruling R15). Records first, then the CSV, then the status, so a
    // crash during this step is redone (by run id) on the next start.
    if (experiment.status === "running") await this.#recordInterrupted(experiment, runs, paths.runs);
    const state = this.#newState(experiment, runs, null, corruptLines);
    if (experiment.status === "running") {
      experiment.status = "interrupted";
      experiment.ended = this.#now().toISOString();
      await this.#writeResults(state, runs);
      await this.#saveExperiment(state).catch(error => { experiment.writeError ??= error.message; });
      this.#experiments.set(name, state);
      this.#touch(name);
    } else {
      // Counts are kept; the records are read again when the experiment is opened.
      state.runs = null;
      this.#experiments.set(name, state);
    }
  }

  // Appends an interrupted record for each planned run without one. An older experiment.json has no plan: then only
  // what finished is kept and nothing is invented.
  async #recordInterrupted(experiment, runs, path) {
    if (!Array.isArray(experiment.plan)) return;
    const have = new Set(runs.map(run => run?.run_id));
    const at = this.#now();
    const target = recordTargetOf(experiment.target ?? {});
    const records = [];
    for (const planned of experiment.plan) {
      if (typeof planned?.run_id !== "string" || have.has(planned.run_id)) continue;
      have.add(planned.run_id);
      const fields = {
        experimentId: experiment.id, runId: planned.run_id, designPoint: planned.design_point ?? null,
        replicate: planned.replicate ?? null, rerun: planned.rerun ?? 0, target, parameters: planned.parameters ?? {},
        seed: Number.isFinite(planned.seed) ? planned.seed : null, status: "interrupted", error: INTERRUPTED_ERROR,
        startedAt: at, endedAt: at,
        provenance: { git_commit: experiment.provenance?.git_commit ?? null, git_dirty: experiment.provenance?.git_dirty ?? null,
          source_sha256: null, native_core_sha256: null, command: null },
      };
      try {
        records.push(buildResult(fields));
      } catch (error) {
        records.push(fallbackRecord(fields, error));
      }
    }
    if (!records.length) return;
    await repairTail(path);
    await appendFile(path, records.map(record => `${JSON.stringify(record)}\n`).join(""));
    runs.push(...records);
  }

  // Writes repro.json beside the results; a failure is recorded on the experiment, not thrown.
  async #writeRepro(state, target, final) {
    const { experiment } = state;
    try {
      const repro = buildRepro({ ...experiment, ...final }, state.runs ?? [], { target });
      await this.#io(state, () => writeAtomic(this.#paths(experiment.id).repro, `${JSON.stringify(repro, null, 2)}\n`));
    } catch (error) {
      experiment.writeError ??= `無法寫入 repro.json：${error.message}`;
    }
  }

  // Writes results.csv; a failure is recorded on the experiment (and logged) instead of failing the caller.
  async #writeResults(state, runs) {
    const { experiment } = state;
    try {
      await this.#io(state, () => writeCsv(this.#paths(experiment.id).csv, experiment, runs));
      experiment.csvError = null;
    } catch (error) {
      experiment.csvError = error.message;
    }
  }

  // A custom scenario is stored in the design (the experiment must not depend on a file that can change later): the design's own
  // `scenario`, or the one the scenario source knows by the target's id.
  async #resolveDesign(design) {
    if (design?.target?.kind === "user-scenario" && !(design.scenario && typeof design.scenario === "object")) {
      const scenario = await this.#scenarios?.get(design.target.id);
      if (!scenario) throw httpError(400, `找不到自訂場景 ${JSON.stringify(design.target.id)}。`);
      design = { ...design, scenario };
    }
    return design;
  }

  async create(input) {
    const design = await this.#resolveDesign(input);
    const target = targetOfDesign(design);
    if (!target) throw httpError(400, "找不到實驗目標。");
    const { points, runs, settings } = await expandDesign(design, target, { env: this.#env });
    let limits;
    try {
      limits = labLimits(this.#env);
    } catch (error) {
      throw httpError(500, error.message);
    }
    await mkdir(this.#dir, { recursive: true });
    const created = this.#now();
    let id;
    for (let attempt = 0; ; attempt++) {
      id = `${stampId(created)}-${randomBytes(2).toString("hex")}`;
      try {
        await mkdir(join(this.#dir, id));
        break;
      } catch (error) {
        if (error.code !== "EEXIST" || attempt > 50) throw error;
      }
    }
    const warn = [];
    const attempt = (label, work, fallback) => Promise.resolve().then(work).catch(error => {
      warn.push(`${label}: ${error.message}`);
      return fallback;
    });
    // undefined marks a native hash that could not be computed; null means no native core is in use.
    const [git, source, native, cli] = await Promise.all([
      attempt("git", () => this.#git(this.#root), { commit: null, dirty: null }),
      attempt("source-fingerprint", () => this.#fingerprint(this.#root), { sha256: null }),
      attempt("native-core", () => this.#nativeCore(), undefined),
      attempt("core-cli", () => this.#coreCli(), undefined),
    ]);
    const experiment = {
      schema: EXPERIMENT_SCHEMA, id, created: created.toISOString(), ended: null, status: "running",
      target: { kind: target.kind, id: target.id }, label: target.label, design, settings, points, total: runs.length,
      // What each swept or fixed number is called, so that the results page need not show the program's key.
      names: Object.fromEntries([...Object.keys(design.fixed ?? {}), ...(design.vary ?? []).map(item => item.key)]
        .map(key => [key, target.parameters.find(param => param.key === key)?.label]).filter(([, name]) => name)),
      provenance: { git_commit: git.commit, git_dirty: git.dirty, source_sha256: source?.sha256 ?? null, native_core_sha256: native ?? null,
        core_cli_sha256: cli?.sha256 ?? null, core_cli_path: cli?.path ?? null },
      warnings: warn, sourceChanged: false, writeError: null, csvError: null,
      // The lab's limits at the start: part of how the experiment was run (reproduction record).
      environment: environment(),
      lab: { max_concurrency: limits.maxConcurrency, wrapper: limits.wrapper, wrapper_abort_code: limits.wrapperAbortCode,
        cooldown_s: limits.cooldownS },
      // Ruling R15: the runs to do, so that after a restart the ones that never finished can be recorded as interrupted.
      plan: runs.map(({ run_id, design_point, replicate, rerun, seed, parameters }) => ({ run_id, design_point, replicate, rerun, seed, parameters })),
    };
    const state = this.#newState(experiment, [],
      { cancelled: false, reason: null, note: null, controllers: new Set(), wakers: new Set(), startNativeKnown: native !== undefined, startCliKnown: cli !== undefined });
    try {
      await writeAtomic(this.#paths(id).experiment, `${JSON.stringify(experiment, null, 2)}\n`);
    } catch (error) {
      await rm(this.#paths(id).base, { recursive: true, force: true });
      throw error;
    }
    this.#experiments.set(id, state);
    state.active.done = this.#run(state, target, runs).catch(error => this.#log(`實驗 ${id} 失敗：${error.message}`));
    return this.#summary(state);
  }

  async #run(state, target, runs) {
    const { experiment } = state;
    const paths = this.#paths(experiment.id);
    const { settings } = experiment;
    const recordTarget = recordTargetOf(target);

    // Every run ends here exactly once: the record joins the in-memory list (which get() serves) before the counts
    // move, and is then appended to runs.jsonl. A disk failure is noted on the experiment, not lost.
    const finish = (run, fields) => {
      const all = {
        experimentId: experiment.id, runId: run.run_id, designPoint: run.design_point, replicate: run.replicate, rerun: run.rerun,
        target: recordTarget, parameters: run.parameters, requestedParameters: null, seed: run.seed, ...fields,
      };
      let record;
      let line;
      try {
        record = buildResult(all);
        line = JSON.stringify(record);
      } catch (error) {
        record = fallbackRecord(all, error);
        line = JSON.stringify(record);
      }
      state.runs.push(record);
      state.sorted = null;
      state.summary = null;
      if (record.status in state.counts) state.counts[record.status]++;
      if (record.status === "done" && Number.isFinite(record.wall_s)) state.wall += record.wall_s;
      state.finished++;
      return this.#io(state, () => appendFile(paths.runs, `${line}\n`)).catch(error => {
        experiment.writeError ??= `無法寫入 runs.jsonl：${error.message}`;
      });
    };
    const baseProvenance = { git_commit: experiment.provenance.git_commit, git_dirty: experiment.provenance.git_dirty };

    // A run that never started is recorded with the stop reason, so done + failed + timeout + cancelled + interrupted
    // === total.
    const unstarted = run => {
      const at = this.#now();
      const interrupted = state.active.reason === "interrupted";
      return finish(run, { status: state.active.reason, error: interrupted ? state.active.note ?? INTERRUPTED_ERROR : null, startedAt: at, endedAt: at,
        provenance: { ...baseProvenance, source_sha256: null, native_core_sha256: null, command: null } });
    };

    const one = async run => {
      if (state.active.cancelled) return unstarted(run);
      const warnings = [];
      // Ruling R16: the code version is the pair (source hash, native core hash); both are taken per run, and the
      // native one is what the record carries, so the flag and the grouping read the same value.
      const [sourceHash, nativeHash, cliInfo] = await Promise.allSettled([this.#fingerprint(this.#root), this.#nativeCore(), this.#coreCli()]);
      const source = sourceHash.status === "fulfilled" ? sourceHash.value?.sha256 ?? null : null;
      if (sourceHash.status === "rejected") warnings.push(`source-fingerprint-failed: ${sourceHash.reason?.message ?? sourceHash.reason}`);
      const native = nativeHash.status === "fulfilled" ? nativeHash.value ?? null : null;
      if (nativeHash.status === "rejected") warnings.push(`native-core-hash-failed: ${nativeHash.reason?.message ?? nativeHash.reason}`);
      const cli = cliInfo.status === "fulfilled" ? cliInfo.value ?? null : null;
      if (cliInfo.status === "rejected") warnings.push(`core-cli-hash-failed: ${cliInfo.reason?.message ?? cliInfo.reason}`);
      // Cancelled while hashing: the run has still not started.
      if (state.active.cancelled) return unstarted(run);
      const start = experiment.provenance;
      // An unknown hash (on either side) is not evidence of a change.
      const sourceMoved = source && start.source_sha256 && source !== start.source_sha256;
      const nativeMoved = nativeHash.status === "fulfilled" && state.active.startNativeKnown && native !== start.native_core_sha256;
      // The C++ CLI binary is code too; an unreadable or missing one (no hash) is not evidence of a change.
      const cliMoved = cliInfo.status === "fulfilled" && state.active.startCliKnown && Boolean(cli?.sha256) && Boolean(start.core_cli_sha256)
        && cli.sha256 !== start.core_cli_sha256;
      if ((sourceMoved || nativeMoved || cliMoved) && !experiment.sourceChanged) {
        experiment.sourceChanged = true;
        state.summary = null;
        this.#saveExperiment(state).catch(() => {});
      }
      // One controller per run: a shared signal would collect a listener per concurrent run.
      const controller = new AbortController();
      state.active.controllers.add(controller);
      const startedAt = this.#now();
      let res;
      try {
        res = await this.#execute(target, run, { workDir: paths.base, timeoutMs: settings.timeoutS * 1000,
          keepReplays: settings.keepReplays, durationS: settings.durationS, signal: controller.signal,
          wrapper: experiment.lab?.wrapper ?? null, wrapperAbortCode: experiment.lab?.wrapper_abort_code ?? null });
      } catch (error) {
        res = { status: "failed", error: error?.message ?? String(error) };
      } finally {
        state.active.controllers.delete(controller);
      }
      if (res?.country) experiment.country ??= res.country;
      const known = RUN_STATUSES.includes(res?.status);
      // The wrapper stopped this run (overheating): the next ones would be stopped the same way, so the experiment stops
      // here with that reason. What finished is kept.
      if (known && res.status === "interrupted" && res.abortedBy === "wrapper") {
        this.#stop(state, "interrupted", res.error);
        experiment.stopReason ??= res.error ?? null;
      }
      // A run killed by the shutdown reads as cancelled to runTarget; it was interrupted, not cancelled by the user.
      const interrupted = known && res.status === "cancelled" && state.active.reason === "interrupted";
      const status = interrupted ? "interrupted" : known ? res.status : "failed";
      return finish(run, {
        status, error: interrupted ? INTERRUPTED_ERROR : known ? res.error ?? null : `執行器回傳未知的狀態 ${JSON.stringify(res?.status)}`,
        warnings: unique([...warnings, ...(res?.warnings ?? [])]), startedAt, endedAt: this.#now(),
        provenance: { ...baseProvenance, source_sha256: source, native_core_sha256: native,
          core_cli_sha256: cli?.sha256 ?? null, core_cli_path: cli?.path ?? null,
          command: res?.command ?? null, replay_command: res?.replayCommand ?? null, engine: res?.engine ?? null,
          // A custom scenario: the hashes of what this run compiled and ran (UI-5).
          ...(res?.scenario && { scenario_sha256: res.scenario.scenario_sha256 ?? null, package_sha256: res.scenario.package_sha256 ?? null,
            package_files: res.scenario.hashes ?? null }) },
        metrics: res?.metrics ?? [], outputs: res?.outputs ?? [],
      });
    };

    let next = 0;
    const cooldownMs = (experiment.lab?.cooldown_s ?? 0) * 1000;
    const worker = async () => {
      while (next < runs.length) {
        // Between runs, not before the first one.
        if (next > 0 && cooldownMs > 0 && !state.active.cancelled) await this.#sleep(state, cooldownMs);
        if (next >= runs.length) break;
        const run = runs[next++];
        try {
          await one(run);
        } catch (error) {
          this.#log(`實驗 ${experiment.id} 的 ${run.run_id} 無法記錄：${error.message}`);
        }
      }
    };
    try {
      await Promise.all(Array.from({ length: Math.min(settings.concurrency, runs.length) }, worker));
    } finally {
      // The CSV is on disk before the experiment reads as finished, so a client that sees "done" can fetch it.
      await this.#writeResults(state, state.runs);
      // A cancel that arrived after the last run left nothing stopped: the experiment simply finished.
      const { reason } = state.active;
      const status = state.active.cancelled && state.counts[reason] > 0 ? reason : "done";
      const ended = this.#now().toISOString();
      await this.#writeRepro(state, target, { status, ended });
      experiment.status = status;
      experiment.ended = ended;
      await this.#saveExperiment(state).catch(error => { experiment.writeError ??= `無法寫入 experiment.json：${error.message}`; });
      state.active = null;
      this.#touch(experiment.id);
    }
  }

  // Marks the experiment as stopping: the runs in flight are aborted, the ones not started are recorded with the reason.
  #stop(state, reason, note = null) {
    const { active } = state;
    if (!active || active.cancelled) return;
    active.cancelled = true;
    active.reason = STOP_REASONS.includes(reason) ? reason : "cancelled";
    active.note = note;
    for (const controller of active.controllers) controller.abort();
    for (const wake of [...active.wakers]) wake();
  }

  // The cooldown wait; a stop ends it at once.
  #sleep(state, ms) {
    return new Promise(resolve => {
      const done = () => {
        clearTimeout(timer);
        state.active?.wakers.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      state.active.wakers.add(done);
    });
  }

  list() {
    return [...this.#experiments.values()].map(state => this.#summary(state))
      .sort((a, b) => (a.created < b.created ? 1 : a.created > b.created ? -1 : a.id < b.id ? 1 : -1));
  }

  // Served from memory while the experiment runs; the summary is cached until the next run finishes.
  async get(id, { offset = 0, limit = 500, baseline, metric } = {}) {
    const state = this.#state(id);
    const runs = await this.#records(state);
    state.sorted ??= [...runs].sort(byRunId);
    // The summary is cached per control point; any change of the records clears it.
    const control = baseline === undefined ? state.experiment.design?.baseline ?? null : baseline;
    if (state.summary && state.summaryBaseline !== control) state.summary = null;
    state.summaryBaseline = control;
    state.summary ??= summarizeExperiment(state.experiment, runs, { baseline: control });
    const int = (value, fallback) => (Number.isFinite(Number(value)) ? Math.floor(Number(value)) : fallback);
    const from = Math.max(0, int(offset, 0));
    const count = Math.min(MAX_RUNS, Math.max(0, int(limit, 500)));
    // The plan only matters on restart; it is not sent with every poll.
    const { plan, ...experiment } = state.experiment;
    return {
      experiment: { ...experiment, ...this.#summary(state) },
      runs: state.sorted.slice(from, from + count), total: runs.length,
      summary: state.summary, corruptLines: state.corruptLines,
      ...(typeof metric === "string" && metric ? { series: metricSeries(state.experiment, runs, metric) } : {}),
    };
  }

  // reason "interrupted" is the server shutting down (ruling R15); anything else is a user cancel. A cancel that is
  // already under way keeps its reason.
  cancel(id, { reason = "cancelled" } = {}) {
    const state = this.#state(id);
    this.#stop(state, reason);
    return this.#summary(state);
  }

  // The reproduction record, built from the experiment and its records as they are now (also while it runs).
  async repro(id) {
    const state = this.#state(id);
    const runs = await this.#records(state);
    return buildRepro(state.experiment, [...runs].sort(byRunId), { target: targetOfExperiment(state.experiment) });
  }

  // Everything in one file: experiment, reproduction record, summary and all run records.
  async exportData(id) {
    const state = this.#state(id);
    const runs = await this.#records(state);
    const sorted = [...runs].sort(byRunId);
    return buildExport(state.experiment, sorted, summarizeExperiment(state.experiment, runs),
      { target: targetOfExperiment(state.experiment) });
  }

  async remove(id) {
    const state = this.#state(id);
    if (state.experiment.status !== "running") await state.active?.done; // it reads as finished while its last file is being written
    if (state.active) throw httpError(409, "實驗仍在執行，請先取消。");
    await state.io;
    await rm(this.#paths(id).base, { recursive: true, force: true });
    this.#experiments.delete(id);
    this.#cached = this.#cached.filter(other => other !== id);
  }

  wait(id) {
    const state = this.#state(id);
    return state.active?.done ?? Promise.resolve();
  }
}
