// Core sessions for the sandbox (v0.6 T2): one `junction_core_cli <package> --stdin-actions` child per session, driven over
// native pipes (not the mkfifo files of port/native-backend.mjs, which serve synchronous calls). Server side, plain JS.
//
// Ending a session: close the child's stdin. At EOF the CLI reports "Missing boundary action for target tick N" on stderr and
// exits with code 1 (T0 probe, docs/superpowers/research/2026-12-09-v06-baseline.md); that exact exit after a close request is
// a normal close. Any other exit (another message, another code, or no close requested yet) is a core failure and carries the
// exit code and the stderr tail. No signal is used, except SIGKILL when the child ignores EOF for `killGraceMs`.
//
// Constants (docs/superpowers/research/2026-12-09-v06-rules-register.md): K-01 maxSessions 4, K-02 idleMs 300000,
// K-03 maxBatchTicks 10, K-04 killGraceMs 2000, K-05 stderr ring 8192 bytes, K-06 request timeout 10 s.
import { spawn } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { canonicalJson } from "./lab/provenance.mjs";
import { createLiveSession } from "./builder/live-session.mjs";

export const STDERR_RING_BYTES = 8192; // K-05
const SKIP_CHUNK = 20; // ticks per progress step while running on to a later tick
const EOF_MESSAGE = /^(?:.*: )?Missing boundary action for target tick \d+$/u;
const STATUS = {
  bad_request: 400, unknown_session: 404, session_done: 409, restore_mismatch: 409, session_closed: 410, session_limit: 429,
  unsupported: 501, not_available: 501, core_exit: 502, core_protocol: 502, core_unavailable: 503, disposed: 503, timeout: 504,
};

export class SessionError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = "SessionError";
    this.code = code;
    this.status = STATUS[code] ?? 500;
    Object.assign(this, extra);
  }
}

// Last-resort guard (same idea as native-backend.mjs `exitHookInstalled`): a process exit outside `dispose()` must not leave
// orphans. It is an "exit" listener, not a signal handler. Registered once, on the first spawn.
const liveChildren = new Set();
let exitHookInstalled = false;
function installExitHook() {
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on("exit", () => { for (const child of liveChildren) { try { child.kill("SIGKILL"); } catch { /* already gone */ } } });
}

// A scripted action (a sandbox scene's crash script, studio/builder/sandbox-script.mjs) joined to the user's action for one tick: lists
// are concatenated (user rows first); for any other key the user's value stays. Neither input is changed.
export function mergeActions(user, scripted) {
  const merged = { ...user };
  for (const [key, value] of Object.entries(scripted ?? {})) {
    if (Array.isArray(value) && Array.isArray(merged[key])) merged[key] = [...merged[key], ...value];
    else if (merged[key] === undefined) merged[key] = value;
  }
  return merged;
}

// Exact save by re-running (v0.6 T7, rule V6-04, decision U6; an interface-layer feature, not a vehicle rule). A save is
// { schema, package_sha256, tick, actions, frames_sha256 }: the package's content hash, the action lines actually written to the
// core's stdin (scripted actions merged in, `{}` ticks included), and the stream hash of the frames of ticks 1..tick (one canonical
// JSON line per frame, the definition of port/native-backend.mjs). Restoring starts a new child on the same package, writes the same
// lines, and refuses the save unless the replayed frames hash to the stored value. It is valid for the same package and core build
// only, and costs time proportional to `tick`.
export const SAVE_SCHEMA = "core-session-save-v1";
const HEX64 = /^[0-9a-f]{64}$/u;

// Hash of every file under `dir` (sorted relative paths, each with its content hash); null when the directory cannot be read.
function packageHash(dir) {
  try {
    const walk = (base, prefix) => readdirSync(base, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))
      .flatMap(entry => (entry.isDirectory() ? walk(join(base, entry.name), `${prefix}${entry.name}/`) : [[`${prefix}${entry.name}`, join(base, entry.name)]]));
    const hash = createHash("sha256");
    for (const [name, path] of walk(dir, "")) hash.update(`${name}\n${createHash("sha256").update(readFileSync(path)).digest("hex")}\n`);
    return hash.digest("hex");
  } catch { return null; }
}

function checkSave(save) {
  const plain = value => value !== null && typeof value === "object" && !Array.isArray(value);
  if (!plain(save) || save.schema !== SAVE_SCHEMA) throw new SessionError("bad_request", `存檔格式必須是 ${SAVE_SCHEMA}。`);
  if (!HEX64.test(save.package_sha256 ?? "") || !HEX64.test(save.frames_sha256 ?? "")) throw new SessionError("bad_request", "存檔的雜湊必須是 64 位十六進位字串。");
  if (!Number.isInteger(save.tick) || save.tick < 0 || !Array.isArray(save.actions) || save.actions.length !== save.tick || !save.actions.every(plain)) {
    throw new SessionError("bad_request", "存檔的 actions 必須是 tick 個物件。");
  }
}

const tailOf = chunks => Buffer.concat(chunks).subarray(-STDERR_RING_BYTES).toString("utf8");

export function createSessionManager({
  coreCli, maxSessions = 4, idleMs = 300000, maxBatchTicks = 10, killGraceMs = 2000, requestTimeoutMs = 10000,
  clock = Date, spawnFn = spawn,
} = {}) {
  const sessions = new Map();
  let disposed = false;
  let sweepTimer = null;

  const isLive = session => session.state === "opening" || session.state === "running";
  const liveCount = () => [...sessions.values()].filter(isLive).length;

  function stderrTail(session) {
    return tailOf(session.stderr);
  }

  function finish(session, code, signal, spawnError = null) {
    if (session.ended) return;
    session.ended = true;
    clearTimeout(session.killTimer);
    liveChildren.delete(session.child);
    const tail = stderrTail(session);
    session.exit = { code, signal };
    const eof = code === 1 && !signal && tail.trim().split(/\r?\n/u).every(line => EOF_MESSAGE.test(line));
    if (spawnError) {
      session.error = new SessionError("core_unavailable", `無法啟動核心：${spawnError.message}`, { stderrTail: tail });
      session.state = "failed";
    } else if (session.closeRequested) {
      // A requested close ends in the EOF exit (or code 0 when the core already finished); a SIGKILL means it ignored EOF.
      session.clean = !session.forced && (code === 0 || eof);
      if (!session.clean && !session.forced) {
        session.error = new SessionError("core_exit", `核心結束時帶有錯誤（代碼 ${code ?? signal}）：${tail.trim()}`, { exitCode: code, signal, stderrTail: tail });
      }
      if (session.state !== "failed") session.state = session.state === "done" ? "done" : "closed";
    } else if (code === 0 && !signal) {
      session.state = "done"; // the core ran to its end by itself
      session.clean = true;
    } else {
      session.state = "failed";
      session.error = new SessionError("core_exit", `核心異常結束（${signal ? `信號 ${signal}` : `結束代碼 ${code}`}）：${tail.trim()}`, { exitCode: code, signal, stderrTail: tail });
    }
    const reason = session.error ?? new SessionError("session_closed", "工作階段已結束。");
    for (const waiter of session.waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(reason); }
    if (session.removeOnEnd) sessions.delete(session.id);
    session.resolveExited();
    const onClose = session.onClose;
    session.onClose = null;
    try { onClose?.(); } catch { /* a release hook must not break the manager */ }
  }

  function beginClose(session) {
    if (session.closeRequested) return;
    session.closeRequested = true;
    if (session.ended) return;
    try { session.child.stdin.end(); } catch { /* already closed */ }
    session.killTimer = setTimeout(() => {
      if (session.ended) return;
      session.forced = true;
      try { session.child.kill("SIGKILL"); } catch { /* already gone */ }
    }, killGraceMs);
  }

  function nextRow(session) {
    if (session.rows.length) return Promise.resolve(session.rows.shift());
    if (session.ended) return Promise.reject(session.error ?? new SessionError("session_closed", "工作階段已結束。"));
    return new Promise((resolve, reject) => {
      const waiter = { resolve, reject, timer: null };
      waiter.timer = setTimeout(() => {
        session.waiters.splice(session.waiters.indexOf(waiter), 1);
        session.error = new SessionError("timeout", `核心在 ${requestTimeoutMs} ms 內沒有回應。`);
        session.state = "failed";
        beginClose(session);
        reject(session.error);
      }, requestTimeoutMs);
      session.waiters.push(waiter);
    });
  }

  function onStdout(session, text) {
    session.buffer += text;
    let newline;
    while ((newline = session.buffer.indexOf("\n")) >= 0) {
      const line = session.buffer.slice(0, newline).trim();
      session.buffer = session.buffer.slice(newline + 1);
      if (!line) continue;
      if (session.drop > 0) { session.drop -= 1; continue; } // frames being skipped on the way to a later tick
      let row;
      try { row = JSON.parse(line); } catch {
        session.error = new SessionError("core_protocol", "核心輸出不是 JSON 行。");
        session.state = "failed";
        for (const waiter of session.waiters.splice(0)) { clearTimeout(waiter.timer); waiter.reject(session.error); }
        beginClose(session);
        return;
      }
      const waiter = session.waiters.shift();
      if (waiter) { clearTimeout(waiter.timer); waiter.resolve(row); } else session.rows.push(row);
    }
  }

  function startSweeper() {
    if (sweepTimer || disposed) return;
    sweepTimer = setInterval(() => { sweep(); }, Math.max(100, Math.min(idleMs / 4, 5000)));
    sweepTimer.unref();
  }

  // Closes every session idle for more than `idleMs` by `clock.now()`; returns their ids. Runs on a timer and may be called directly.
  function sweep() {
    const closed = [];
    for (const [id, session] of sessions) {
      if (clock.now() - session.lastActive <= idleMs) continue;
      closed.push(id);
      if (session.ended) sessions.delete(id);
      else { session.removeOnEnd = true; beginClose(session); }
    }
    return closed;
  }

  function get(id) {
    const session = sessions.get(id);
    if (!session) throw new SessionError("unknown_session", "找不到這個核心工作階段。");
    return session;
  }

  // Runs on without sending the frames: `{}` lines in chunks, only the last frame of each read. The log stays complete (so the tick is
  // right); the frame hash does not cover the skipped frames, so such a session cannot be saved.
  async function skip(session, target, onProgress) {
    session.unsaveable = true;
    while (session.tick < target && session.state === "running") {
      const count = Math.min(SKIP_CHUNK, target - session.tick);
      session.drop = count - 1;
      if (!session.child.stdin.writable) throw session.error ?? new SessionError("session_closed", "工作階段已結束。");
      session.child.stdin.write("{}\n".repeat(count));
      const row = await nextRow(session);
      for (let index = 0; index < count; index += 1) session.log.push({});
      session.lastFrame = row;
      session.tick = row.observation?.tick ?? session.tick + count;
      session.lastActive = clock.now();
      if (row.done) { session.state = "done"; beginClose(session); }
      onProgress?.(session.tick);
    }
  }

  async function open({ packageDir, restore = null, unmapped = [], onClose = null, scripter = null, skipTo = 0, onProgress = null, signal = null } = {}) {
    if (disposed) throw new SessionError("disposed", "核心工作階段管理員已關閉。");
    if (typeof packageDir !== "string" || !packageDir) throw new SessionError("bad_request", "packageDir 必須是字串。");
    const cli = typeof coreCli === "function" ? coreCli() : coreCli;
    if (!cli) throw new SessionError("core_unavailable", "找不到 C++ 核心（JUNCTION_CORE_CLI 沒有設定）。");
    if (restore !== null) checkSave(restore);
    const packageSha = packageHash(packageDir);
    if (restore !== null && packageSha !== restore.package_sha256) {
      throw new SessionError("restore_mismatch", "存檔屬於另一份套件（package_sha256 不符），不能還原。");
    }
    if (liveCount() >= maxSessions) throw new SessionError("session_limit", `核心工作階段已達上限 ${maxSessions}。`);
    installExitHook();
    const child = spawnFn(cli, [packageDir, "--stdin-actions", "--vehicle-lights"], { stdio: ["pipe", "pipe", "pipe"] });
    let resolveExited;
    const session = {
      id: randomBytes(8).toString("hex"), child, state: "opening", lastActive: clock.now(), rows: [], waiters: [], buffer: "",
      stderr: [], closeRequested: false, ended: false, forced: false, clean: null, exit: null, error: null, tick: 0, killTimer: null,
      chain: Promise.resolve(), onClose, scripter, lastFrame: null,
      pending: [], controlSerial: 0, controlHistory: [],
      packageSha, log: [], framesHash: createHash("sha256"), exited: new Promise(done => { resolveExited = done; }),
    };
    session.resolveExited = resolveExited;
    sessions.set(session.id, session);
    liveChildren.add(child);
    child.stdout.setEncoding("utf8");
    child.stdout.on("data", text => onStdout(session, text));
    child.stderr.on("data", chunk => {
      session.stderr.push(Buffer.from(chunk));
      const bytes = Buffer.concat(session.stderr).subarray(-STDERR_RING_BYTES);
      session.stderr = [bytes];
    });
    child.stdin.on("error", () => { /* EPIPE after the child went away; the close event reports it */ });
    child.on("error", error => { if (child.pid === undefined) finish(session, null, null, error); });
    child.on("close", (code, signal) => finish(session, code, signal));
    startSweeper();
    let refusal = null;
    try {
      const scene = await nextRow(session);
      let frame = await nextRow(session);
      if (scene.type !== "scene" || frame.type !== "frame") throw new SessionError("core_protocol", "核心的前兩行不是 scene 與 frame。");
      session.state = "running";
      session.tick = frame.observation?.tick ?? 0;
      session.lastFrame = frame;
      if (restore !== null) {
        // Replay the recorded lines as they were written (the scripted part is already merged in). The scripter still sees every frame,
        // so its state ends up where the original session's was; what it would add now is dropped.
        for (const line of restore.actions) {
          session.scripter?.next(session.lastFrame);
          frame = await advance(session, line);
          if (frame.done && session.log.length < restore.tick) { refusal = new SessionError("restore_mismatch", "重跑在存檔的 tick 之前就結束，存檔與核心不符。"); throw refusal; }
        }
        if (session.framesHash.copy().digest("hex") !== restore.frames_sha256) {
          refusal = new SessionError("restore_mismatch", "重跑的 frame 雜湊與存檔不符（存檔被改過，或核心版本不同）。");
          throw refusal;
        }
      }
      if (restore !== null) {
        // The markers of the changes the saved run carried (their ids and words are not in the save; the kinds are).
        session.controlHistory = restore.actions.flatMap((line, index) => Array.isArray(line.controls)
          ? [{ id: null, tick: index + 1, label: "", kinds: [...new Set(line.controls.map(item => item?.kind).filter(Boolean))] }] : []);
      }
      if (skipTo > session.tick) {
        const cancel = () => beginClose(session);
        signal?.addEventListener("abort", cancel, { once: true });
        try {
          await skip(session, skipTo, onProgress);
        } finally {
          signal?.removeEventListener("abort", cancel);
        }
        if (signal?.aborted) throw new SessionError("session_closed", "已取消。");
        frame = session.lastFrame;
      }
      session.lastActive = clock.now();
      return { id: session.id, scene, frame, unmapped, ...(restore !== null ? { restored: true, controls: session.controlHistory.map(item => ({ ...item })) } : {}) };
    } catch (error) {
      const failure = refusal ?? session.error ?? error;
      session.state = "failed";
      beginClose(session);
      await session.exited;
      sessions.delete(session.id);
      throw refusal ?? session.error ?? failure;
    }
  }

  // One tick: write one action line, read one frame, and record both. The log and the hash are updated only when the frame is in, so a
  // save is always consistent: `log.length` equals the tick of the last frame hashed, even while a step is still running.
  async function advance(session, sent) {
    if (!session.child.stdin.writable) throw session.error ?? new SessionError("session_closed", "工作階段已結束。");
    session.child.stdin.write(`${JSON.stringify(sent)}\n`);
    const row = await nextRow(session);
    if (row.type !== "frame") throw new SessionError("core_protocol", `核心回傳了未預期的列：${row.type}`);
    session.log.push(JSON.parse(JSON.stringify(sent)));
    session.framesHash.update(`${canonicalJson(row)}\n`);
    session.lastFrame = row;
    session.tick = row.observation?.tick ?? session.tick + 1;
    if (row.done) { session.state = "done"; beginClose(session); }
    return row;
  }

  function actionLines(action, ticks) {
    if (action === undefined || action === null) return [];
    const list = Array.isArray(action) ? action : [action];
    if (list.length > ticks || list.some(item => item === null || typeof item !== "object" || Array.isArray(item))) {
      throw new SessionError("bad_request", "action 必須是物件，或每個 tick 一個物件的陣列（不超過 ticks）。");
    }
    return list;
  }

  function step(id, { ticks = 1, action = {} } = {}) {
    let session;
    try { session = get(id); } catch (error) { return Promise.reject(error); }
    if (!Number.isInteger(ticks) || ticks < 1) return Promise.reject(new SessionError("bad_request", "ticks 必須是正整數。"));
    const count = Math.min(ticks, maxBatchTicks);
    let actions;
    try { actions = actionLines(action, count); } catch (error) { return Promise.reject(error); }
    const run = async () => {
      if (session.error) throw session.error;
      if (session.state === "done") throw new SessionError("session_done", "模擬已經結束。");
      if (session.state !== "running") throw new SessionError("session_closed", "工作階段已結束。");
      session.lastActive = clock.now();
      const frames = [];
      const events = [];
      const applied = [];
      for (let index = 0; index < count; index += 1) {
        let sent = session.scripter ? mergeActions(actions[index] ?? {}, session.scripter.next(session.lastFrame)) : actions[index] ?? {};
        // v0.8: live changes queued by queueControls ride on this tick's action line, so the log (and an exact save) holds them.
        const queued = session.pending.splice(0);
        if (queued.length) sent = mergeActions(sent, { controls: queued.flatMap(item => item.controls) });
        const row = await advance(session, sent);
        for (const item of queued) {
          const entry = { id: item.id, tick: session.log.length, label: item.label, kinds: item.kinds };
          applied.push(entry);
          session.controlHistory.push(entry);
          item.onApplied?.(entry.tick);
        }
        frames.push(row);
        for (const event of row.events ?? []) events.push(event);
        if (row.done) break;
      }
      session.lastActive = clock.now();
      const reply = { frames, events, done: session.state === "done", ...(applied.length ? { applied } : {}) };
      if (count < ticks) Object.assign(reply, { truncated: true, requested_ticks: ticks, max_batch_ticks: maxBatchTicks });
      return reply;
    };
    const result = session.chain.then(run);
    session.chain = result.catch(() => {});
    return result;
  }

  // v0.8: a live change for the next tick the session steps. Returns its id; the step reply that carries it lists it under `applied`
  // with the tick it took effect at. Several queued changes go out together, in order.
  function queueControls(id, { controls, label = "", kinds = [], onApplied = null } = {}) {
    const session = get(id);
    if (session.error) throw session.error;
    if (session.state === "done") throw new SessionError("session_done", "模擬已經結束。");
    if (session.state !== "running") throw new SessionError("session_closed", "工作階段已結束。");
    if (!Array.isArray(controls) || !controls.length) throw new SessionError("bad_request", "沒有可送進核心的變更。");
    session.lastActive = clock.now();
    session.controlSerial += 1;
    session.pending.push({ id: session.controlSerial, controls, label, kinds, onApplied });
    return { id: session.controlSerial, after_tick: session.log.length };
  }

  function state(id) {
    const session = get(id);
    session.lastActive = clock.now();
    const reply = { id, status: session.state, tick: session.tick, done: session.state === "done",
      ...(session.controlHistory.length ? { controls: session.controlHistory.map(item => ({ ...item })) } : {}) };
    if (session.error) Object.assign(reply, { error: session.error.message, exit_code: session.error.exitCode ?? null });
    return reply;
  }

  async function close(id) {
    const session = get(id);
    beginClose(session);
    await session.exited;
    sessions.delete(id);
    return {
      id, clean: session.clean === true, forced: session.forced, exit_code: session.exit?.code ?? null, signal: session.exit?.signal ?? null,
      ...(session.error ? { error: session.error.message } : {}),
    };
  }

  // Closes every child: stdin first, SIGKILL after killGraceMs. Called once from the server's `shutdown`; it adds no signal handler.
  async function dispose() {
    disposed = true;
    clearInterval(sweepTimer);
    sweepTimer = null;
    const all = [...sessions.values()];
    for (const session of all) beginClose(session);
    await Promise.all(all.map(session => session.exited));
    sessions.clear();
  }

  function save(id) {
    const session = get(id);
    if (session.error) throw session.error;
    if (session.state !== "running" && session.state !== "done") throw new SessionError("session_closed", "工作階段已結束，不能存檔。");
    if (session.unsaveable) throw new SessionError("not_available", "接續重播的工作階段不能存檔。");
    if (session.packageSha === null) throw new SessionError("not_available", "讀不到套件目錄，不能存檔。");
    session.lastActive = clock.now();
    return {
      schema: SAVE_SCHEMA, package_sha256: session.packageSha, tick: session.log.length,
      actions: structuredClone(session.log), frames_sha256: session.framesHash.copy().digest("hex"),
    };
  }

  return { open, step, queueControls, state, save, close, dispose, sweep };
}

// HTTP surface, mounted by studio/server.mjs under /studio-api. The open route takes { scenarioId, settings, durationS } and never
// a path: the package comes from `packageFor(scenarioId, settings, durationS)` (T3), which returns { packageDir, unmapped?, release? }.
// Without it every open answers 501 not_available. `release` runs once when the session ends, for any reason.
const OPEN_KEYS = new Set(["scenarioId", "settings", "durationS"]);
const ID = /^[0-9a-f]{16}$/u;
// Save and restore routes (v0.7 T11). save takes { sessionId }; restore takes { save } and the save object has exactly the five keys of
// SAVE_SCHEMA, so no path or package field of any kind can ride along. The save file names the package by hash only, so the server
// remembers, per package hash, the open request (scenarioId, settings, durationS) that made it and exports that request again at restore
// time. A hash this server never opened is refused (restore_mismatch): a save is valid for the same package and core build only.
const SAVE_KEYS = ["actions", "frames_sha256", "package_sha256", "schema", "tick"];
const MAX_REMEMBERED_PACKAGES = 64;

export function createCoreSandboxRoutes({ manager, packageFor = null, readBody }) {
  const fail = (response, send, error) => {
    if (!(error instanceof SessionError)) throw error;
    send(response, error.status, { error: error.message, code: error.code, ...(error.stderrTail !== undefined ? { stderr_tail: error.stderrTail } : {}), ...(error.exitCode !== undefined ? { exit_code: error.exitCode } : {}) });
  };
  const requests = new Map(); // session id -> the open request that made it
  const packages = new Map(); // package_sha256 -> open request (insertion order, bounded)
  const lives = new Map(); // session id -> { live, entries } the v0.8 live-settings state of that session
  const histories = new Map(); // frames_sha256 of a save -> the page requests that made it, to rebuild the live state at restore
  const plainBody = body => {
    if (body === null || typeof body !== "object" || Array.isArray(body)) throw new SessionError("bad_request", "請求內容必須是物件。");
    return body;
  };
  const onlyKeys = (body, allowed, name) => {
    for (const key of Object.keys(body)) if (!allowed.includes(key)) throw new SessionError("bad_request", `不接受欄位 ${key}；${name} 只收 ${allowed.join("、")}。`);
  };
  // Opens a session from a package request, remembers the request for save, and releases the package when the open fails.
  async function openFrom(origin, restore) {
    const source = await packageFor(origin.scenarioId, origin.settings, origin.durationS);
    const holder = { id: null };
    try {
      const opened = await manager.open({
        packageDir: source.packageDir, unmapped: source.unmapped ?? [], scripter: source.scripter ?? null, restore,
        onClose: () => { if (holder.id !== null) { requests.delete(holder.id); lives.delete(holder.id); } source.release?.(); },
      });
      holder.id = opened.id;
      requests.set(opened.id, origin);
      if (source.live) {
        const live = createLiveSession(source.live);
        const entries = [];
        for (const item of restore ? histories.get(restore.frames_sha256) ?? [] : []) { live.change(item.request); entries.push({ ...item }); }
        lives.set(opened.id, { live, entries });
        opened.live = live.describe();
      }
      return opened;
    } catch (error) {
      try { source.release?.(); } catch { /* a release hook must not mask the open error */ }
      throw error;
    }
  }
  return async function coreSandboxRoutes(request, response, route, send) {
    const parts = route.split("/").filter(Boolean);
    if (parts[0] !== "core-sandbox") return false;
    try {
      if (parts.length === 2 && parts[1] === "save" && request.method === "POST") {
        const body = plainBody(await readBody(request));
        onlyKeys(body, ["sessionId"], "save");
        if (typeof body.sessionId !== "string" || !ID.test(body.sessionId)) throw new SessionError("bad_request", "sessionId 必須是 16 位十六進位字串。");
        const save = manager.save(body.sessionId);
        const origin = requests.get(body.sessionId);
        if (origin) {
          packages.delete(save.package_sha256);
          packages.set(save.package_sha256, origin);
          if (packages.size > MAX_REMEMBERED_PACKAGES) packages.delete(packages.keys().next().value);
        }
        const held = lives.get(body.sessionId);
        if (held) {
          histories.delete(save.frames_sha256);
          histories.set(save.frames_sha256, held.entries.filter(item => item.tick !== null && item.tick <= save.tick).map(item => ({ request: item.request, tick: item.tick })));
          if (histories.size > MAX_REMEMBERED_PACKAGES) histories.delete(histories.keys().next().value);
        }
        send(response, 200, save);
        return true;
      }
      if (parts.length === 2 && parts[1] === "restore" && request.method === "POST") {
        const body = plainBody(await readBody(request));
        onlyKeys(body, ["save"], "restore");
        const save = plainBody(body.save);
        if (Object.keys(save).sort().join() !== SAVE_KEYS.join()) throw new SessionError("bad_request", `存檔只能有 ${SAVE_KEYS.join("、")} 這五個欄位。`);
        checkSave(save);
        if (!packageFor) throw new SessionError("not_available", "核心沙盒的套件匯出器尚未提供。");
        const origin = packages.get(save.package_sha256);
        if (!origin) throw new SessionError("restore_mismatch", "這個伺服器沒有開過這份存檔的套件（package_sha256 不明），不能還原。");
        send(response, 200, await openFrom(origin, save));
        return true;
      }
      if (parts.length === 2 && parts[1] === "open" && request.method === "POST") {
        const body = await readBody(request);
        if (body === null || typeof body !== "object" || Array.isArray(body)) throw new SessionError("bad_request", "請求內容必須是物件。");
        for (const key of Object.keys(body)) {
          if (!OPEN_KEYS.has(key)) throw new SessionError("bad_request", `不接受欄位 ${key}；open 只收 scenarioId、settings、durationS。`);
        }
        if (typeof body.scenarioId !== "string" || !body.scenarioId) throw new SessionError("bad_request", "scenarioId 必須是字串。");
        const settings = body.settings ?? {};
        if (settings === null || typeof settings !== "object" || Array.isArray(settings)) throw new SessionError("bad_request", "settings 必須是物件。");
        if (!packageFor) throw new SessionError("not_available", "核心沙盒的套件匯出器尚未提供。");
        send(response, 200, await openFrom({ scenarioId: body.scenarioId, settings, durationS: body.durationS }, null));
        return true;
      }
      const id = parts[1];
      if (parts.length < 2 || !ID.test(id ?? "")) return false;
      if (parts.length === 3 && parts[2] === "step" && request.method === "POST") {
        const body = await readBody(request);
        const reply = await manager.step(id, { ticks: body.ticks, action: body.action });
        const held = lives.get(id);
        for (const item of reply.applied ?? []) { const entry = held?.entries.find(row => row.id === item.id); if (entry) entry.tick = item.tick; }
        send(response, 200, reply);
        return true;
      }
      if (parts.length === 3 && parts[2] === "controls" && request.method === "POST") {
        const held = lives.get(id);
        if (!held) {
          manager.state(id); // an unknown id answers 404 first
          throw new SessionError("not_available", "這個工作階段沒有即時調整（套件沒有 live_controls）。");
        }
        const body = plainBody(await readBody(request));
        onlyKeys(body, ["settings", "rules", "replaceRules", "clearTraffic"], "controls");
        let result;
        try { result = held.live.change(body); } catch (error) { throw new SessionError("bad_request", error.message); }
        let queued = null;
        if (result.controls.length) {
          queued = manager.queueControls(id, { controls: result.controls, label: result.label, kinds: result.kinds });
          held.entries.push({ id: queued.id, request: structuredClone(body), tick: null });
        }
        send(response, 200, { queued: queued !== null, id: queued?.id ?? null, after_tick: queued?.after_tick ?? null, label: result.label, kinds: result.kinds,
          rejected: result.rejected, settings: result.settings, rules_info: result.rules_info });
        return true;
      }
      if (parts.length === 3 && parts[2] === "state" && request.method === "GET") {
        send(response, 200, manager.state(id));
        return true;
      }
      if (parts.length === 2 && request.method === "DELETE") {
        send(response, 200, await manager.close(id));
        return true;
      }
      return false;
    } catch (error) {
      fail(response, send, error);
      return true;
    }
  };
}
