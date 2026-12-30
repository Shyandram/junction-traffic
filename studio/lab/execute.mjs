// Core execution shared by Studio jobs and the experiment runner: spawn a core entry point, stream replays through
// a ".part" draft, keep report stdout, and replay every manifest of an exported package.
import { spawn } from "node:child_process";
import { createWriteStream } from "node:fs";
import { mkdir, mkdtemp, readFile, rename, rm, stat } from "node:fs/promises";
import { dirname, join, relative, resolve, sep } from "node:path";
import { finished } from "node:stream/promises";

import { ROOT, findFiles, withArgs } from "../core-args.mjs";

export const STDOUT_LIMIT = 4_000_000;
// Bound regular snapshots for large region maps. Event ticks are recorded as well.
const REGION_REPLAY_SAMPLES = 1_400;

// On POSIX every core child leads its own process group, so killTree() also ends the processes it starts (a wrapper's
// worker, an exporter's helper); killing the child alone would leave them running unseen.
const GROUPS = process.platform !== "win32";
// Children whose group may still be alive. A detached child no longer gets the terminal's Ctrl-C, so these are
// killed whenever the server exits through "exit" handlers (a second signal's process.exit and crashes included).
const live = new Set();
process.on("exit", () => {
  for (const child of live) killTree(child);
});

export function killTree(child, signal = "SIGKILL") {
  if (GROUPS && Number.isInteger(child?.pid)) {
    try {
      process.kill(-child.pid, signal);
      return true;
    } catch { /* the group is gone (or was never made): fall back to the child itself */ }
  }
  try {
    return child?.kill(signal) ?? false;
  } catch {
    return false;
  }
}

// The native C++ traffic core (junction_core_cli) replaces the JS corridor CLI for a package replay when
// JUNCTION_CORE_CLI names the binary, or when a run asks for engine "cpp" (which also needs that variable). A run can
// ask for engine "js" to keep the JS CLI even when the variable is set. Returns the binary path, or null for JS.
export function cppBinary(engine) {
  if (engine === "js") return null;
  return process.env.JUNCTION_CORE_CLI ? resolve(ROOT, process.env.JUNCTION_CORE_CLI) : null;
}

// `wrapper` is a command (argv array) put in front of the child: `[w0, ...w, executable, ...args]` runs as `w0 ...w executable
// args`, the way `taskset` or a temperature monitor wraps a process. A wrapper that cannot start fails the run; the child is
// never run unwrapped.
export function runNode(args, { onStdout, onStderr, executable = process.execPath, wrapper = null } = {}) {
  const [command, argv] = wrapper?.length ? [wrapper[0], [...wrapper.slice(1), executable, ...args]] : [executable, args];
  const child = spawn(command, argv, { cwd: ROOT, stdio: ["ignore", "pipe", "pipe"], windowsHide: true, detached: GROUPS });
  // An unread pipe fills up and stalls the child, so drain whatever the caller does not want.
  if (onStdout) child.stdout.on("data", onStdout); else child.stdout.resume();
  if (onStderr) child.stderr.on("data", onStderr); else child.stderr.resume();
  live.add(child);
  child.once("close", () => live.delete(child));
  child.once("error", () => live.delete(child));
  return child;
}

export function waitExit(child) {
  return new Promise(resolveExit => {
    child.on("error", error => resolveExit({ code: -1, error }));
    child.on("close", code => resolveExit({ code }));
  });
}

// Last non-empty line of one output chunk, split the way Studio splits job logs; error messages quote it.
const lastLine = chunk => String(chunk).split(/\r?\n/).filter(Boolean).at(-1) ?? null;

// Writes the child's stdout to `target + ".part"` and renames it to `target` on success. `appendix` is a JSONL file
// written after the stream, e.g. the physics sidecar of a package (body segments and visual emitters the core does
// not carry), which the replay merges by time. Returns { bytes }, or { bytes, cancelled: true } without publishing.
export async function streamReplay(args, target, { appendix = null, executable, wrapper = null, onChild, onStderr, onBytes, isCancelled = () => false } = {}) {
  await mkdir(dirname(target), { recursive: true });
  if (isCancelled()) return { bytes: 0, cancelled: true };
  const draft = `${target}.part`;
  const output = createWriteStream(draft, { flags: "wx" });
  let child = null;
  let bytes = 0;
  let stderrLine = null;
  const written = finished(output).catch(error => {
    if (child) killTree(child, "SIGTERM");
    return error;
  });
  try {
    child = runNode(args, {
      executable, wrapper,
      onStdout: chunk => {
        bytes += chunk.length;
        onBytes?.(chunk.length, chunk);
        output.write(chunk);
      },
      onStderr: chunk => {
        stderrLine = lastLine(chunk) ?? stderrLine;
        onStderr?.(chunk);
      },
    });
    onChild?.(child);
    const { code, error } = await waitExit(child);
    if (code === 0 && appendix) {
      const extra = await readFile(appendix);
      bytes += extra.length;
      onBytes?.(extra.length);
      output.write(extra);
    }
    output.end();
    const writeError = await written;
    if (isCancelled()) return { bytes, cancelled: true };
    if (writeError) throw writeError;
    if (code !== 0) throw Object.assign(new Error(error?.message || stderrLine || `程序結束代碼 ${code}`), { exitCode: code });
    await rename(draft, target);
    return { bytes };
  } finally {
    if (!output.closed) output.destroy();
    await written;
    await rm(draft, { force: true });
  }
}

const isFile = path => stat(path).then(info => info.isFile()).catch(() => false);

// Runs one catalog entry. `replayPath(part)` names the replay file for each streamed part; `exportDir` is where a
// package is exported. Returns { stdout, replays: [{ path, part, args, exportArgs? }], exportDir }; `args` is the
// argv that streamed the replay and, for packages, `exportArgs` the export argv that produced its manifest. A cancelled run returns what
// was published so far; `onReplay` hears of each replay as it is published, so a later failure does not lose it.
// Errors from reports and exports carry the captured stdout as `error.stdout`, and the child's exit code as `error.exitCode`.
// `nativeFlags` are added to the C++ binary's argv: display output only (the Studio asks for the lights' state), never what is simulated.
// `wrapper` goes in front of every child (see runNode). A run that falls back from the C++ core to the JS CLI is reported to
// `cppOnly` (a freeway region, v0.4 Task 8b) never falls back: a missing core or a failed C++ run fails the job with the core's message.
// `onFallback(reason)` as well as logged, so a caller that must not hide the engine switch can record it; a child that ended with
// `wrapperAbortCode` was stopped by the wrapper (overheating), and is never retried on the other engine.
export async function executeCore({ entry, args, exportDir = null, engine = undefined, cppOnly = false, nativeFlags = [], replayPath, onChild, onLog, onBytes, onReplay,
  onEngine, onFallback, onExpect, wrapper = null, wrapperAbortCode = null, isCancelled = () => false }) {
  const replays = [];
  const log = text => onLog?.(text);
  const cpp = cppBinary(engine);
  // `nativeArgs` is the argv for the C++ binary (a manifest path and optional --actions); with it the replay is tried
  // on the C++ core first and falls back to the JS CLI when the binary fails (unsupported feature, crash, missing file).
  const stream = async (streamArgs, part, appendix = null, exportArgs = null, nativeArgs = null) => {
    const path = replayPath(part);
    let used = "js";
    let usedArgs = streamArgs;
    let result = null;
    if (cppOnly && !(cpp && nativeArgs)) throw new Error("此執行只在 C++ 核心進行，但 C++ 核心無法使用，不會改用 JS 核心。");
    if (cpp && nativeArgs) {
      try {
        onEngine?.("cpp");
        const coreArgs = [...nativeArgs, ...nativeFlags];
        result = await streamReplay(coreArgs, path, { appendix, executable: cpp, wrapper, onChild, onStderr: log, onBytes, isCancelled });
        used = "cpp";
        usedArgs = [cpp, ...coreArgs];
      } catch (error) {
        if (wrapper && wrapperAbortCode !== null && error.exitCode === wrapperAbortCode) throw error;
        if (cppOnly) throw Object.assign(new Error(`C++ 核心無法執行（${error.message}），此執行不會改用 JS 核心。`), { exitCode: error.exitCode });
        log(`C++ 核心無法執行（${error.message}），改用 JS 核心。`);
        onFallback?.(error.message);
      }
    }
    if (!result) {
      onEngine?.("js");
      result = await streamReplay(streamArgs, path, { appendix, wrapper, onChild, onStderr: log, onBytes, isCancelled });
    }
    if (result.cancelled) return;
    const replay = { path, part, args: usedArgs, engine: used, ...(exportArgs && { exportArgs }) };
    replays.push(replay);
    onReplay?.(replay);
  };

  if (entry.kind === "stream") {
    const jsArgs = [entry.script, ...args];
    if (!cpp || entry.id === "stream-corridor-manifest") {
      await stream(jsArgs, entry.id, null, null, entry.id === "stream-corridor-manifest" ? args : null);
      return { stdout: "", replays, exportDir: null };
    }
    const dir = dirname(resolve(ROOT, replayPath(entry.id)));
    await mkdir(dir, { recursive: true });
    const stage = await mkdtemp(join(dir, ".scenario-"));
    try {
      const pkg = join(stage, "package");
      const output = entry.id === "stream-impact" ? join(stage, "impact.json") : pkg;
      const exportArgs = entry.id === "stream-replay"
        ? [entry.script, "--generate", pkg]
        : entry.id === "stream-impact"
          ? [entry.script, ...args.filter(arg => arg !== "--stream"), "--export", output]
          : [entry.script, ...withArgs(args, ["--export", pkg])];
      let nativeArgs = null;
      if (!isCancelled()) {
        const child = runNode(exportArgs, { onStderr: log, wrapper });
        onChild?.(child);
        const { code } = await waitExit(child);
        if (code === 0) nativeArgs = [output];
        else if (wrapper && wrapperAbortCode !== null && code === wrapperAbortCode) throw Object.assign(new Error(`匯出被包裝指令中止（結束代碼 ${code}）`), { exitCode: code });
        else log(`無法匯出 C++ 串流套件（結束代碼 ${code}）。`);
      }
      if (!isCancelled()) await stream(jsArgs, entry.id, null, exportArgs, nativeArgs);
    } finally {
      await rm(stage, { recursive: true, force: true });
    }
    return { stdout: "", replays, exportDir: null };
  }

  if (entry.kind === "report") {
    let stdout = "";
    let line = null;
    const child = runNode(entry.script ? [entry.script, ...args] : args, {
      wrapper,
      onStdout: chunk => {
        stdout += chunk;
        if (stdout.length > STDOUT_LIMIT) stdout = stdout.slice(-STDOUT_LIMIT);
      },
      onStderr: chunk => {
        line = lastLine(chunk) ?? line;
        log(chunk);
      },
    });
    onChild?.(child);
    const { code, error } = await waitExit(child);
    if (code !== 0) throw Object.assign(new Error(error?.message || line || `程序結束代碼 ${code}`), { stdout, exitCode: code });
    return { stdout, replays, exportDir: null };
  }

  if (entry.kind === "package") {
    if (!exportDir) throw new Error(`${entry.id} needs an export directory.`);
    await mkdir(dirname(exportDir), { recursive: true });
    if (isCancelled()) return { stdout: "", replays, exportDir };
    let stdout = "";
    // The exporter's stdout and stderr both go to the log; a failure quotes whichever line came last.
    let line = null;
    const track = chunk => {
      line = lastLine(chunk) ?? line;
      log(chunk);
    };
    const exportArgs = [entry.script, ...withArgs(args, [entry.exportFlag ?? "--export", exportDir])];
    const child = runNode(exportArgs, {
      wrapper,
      onStdout: chunk => {
        stdout += chunk;
        if (stdout.length > STDOUT_LIMIT) stdout = stdout.slice(-STDOUT_LIMIT);
        track(chunk);
      },
      onStderr: track,
    });
    onChild?.(child);
    const { code, error } = await waitExit(child);
    if (code !== 0) throw Object.assign(new Error(error?.message || line || `匯出失敗，代碼 ${code}`), { stdout, exitCode: code });
    const manifests = await findFiles(name => name === "manifest.json", exportDir);
    if (!manifests.length) throw new Error("匯出的套件中沒有 manifest.json。");
    for (const manifest of manifests) {
      if (isCancelled()) break;
      const path = resolve(ROOT, manifest);
      const label = relative(exportDir, path).split(sep).slice(0, -1).join("-") || entry.id;
      log(`串流 ${manifest}`);
      // Closed-loop packages (synchronous boundary) ship their recorded boundary actions next to the manifest.
      const actions = join(dirname(path), "actions.jsonl");
      const sidecar = join(dirname(path), "physics-sidecar.jsonl");
      const hasActions = await isFile(actions);
      const hasSidecar = await isFile(sidecar);
      const actionArgs = hasActions ? ["--actions", actions] : [];
      let recordArgs = [];
      if (entry.id === "package-site" && (args.includes("--bounds") || (args.includes("--demand") && args[args.indexOf("--demand") + 1] !== "none")) && !hasActions && !hasSidecar) {
        const { duration_ticks: ticks } = JSON.parse(await readFile(path, "utf8"));
        if (ticks > REGION_REPLAY_SAMPLES) recordArgs = ["--record-stride", String(Math.ceil(ticks / REGION_REPLAY_SAMPLES))];
      }
      // The frames this run will write, for the share done.
      if (onExpect) {
        const { duration_ticks: ticks } = JSON.parse(await readFile(path, "utf8"));
        onExpect(Math.ceil(ticks / Number(recordArgs[1] ?? 1)) + 1);
      }
      const packageArgs = [path, ...actionArgs, ...recordArgs];
      await stream(["research/corridor-cli.mjs", ...packageArgs],
        `${entry.id}-${label}`, hasSidecar ? sidecar : null, exportArgs, packageArgs);
    }
    return { stdout, replays, exportDir };
  }

  throw new Error(`Unsupported entry kind ${entry.kind}`);
}
