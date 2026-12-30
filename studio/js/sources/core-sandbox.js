// Core-backed sandbox source (v0.6 T4): display only. The traffic runs in the C++ core on the server (T2 sessions behind
// /studio-api/core-sandbox); this side asks for batches of ticks, adapts the frames and drives the existing renderer. It never runs
// the JS engine and never falls back to it: when the core cannot answer the source goes to status "error" and says why (decision U2).
//
// Same public face as SandboxSource (kind "sandbox"). Settings that the core cannot change while it runs are applied by opening a new
// session with the same seed (decision U4, rule V6-09). From v0.8 a session whose package carries closed_loop.live_controls also takes
// changes while it runs: `capabilities.settings` is "live", and setLive / applyRules / clearTraffic send them to the server, which
// queues them as recorded control actions for the next tick (studio/builder/live-session.mjs, native/core/world/live_controls.h).
// Constants (docs/superpowers/research/2026-12-09-v06-rules-register.md): K-03 batch of at most 10 ticks, K-06 request timeout 10 s,
// K-11 session length up to 3600 s.
import { COMMON_SETTINGS, SCENARIOS } from "../../sandbox/scenarios.js";
import { describeEvent, interpolateObservation, resolveEventPosition } from "./common.js";
import { permanentDeformationEnabled, permanentShorteningTimes } from "../crush.js";
import { adaptCoreFrame } from "./core-frame-adapter.js";
import { replaySignals } from "./replay-signals.js";
import { signalVehicles } from "./vehicle-lights.js";

export const CORE_API = "/studio-api/core-sandbox";
export const BATCH_TICKS = 10; // K-03
export const REQUEST_TIMEOUT_MS = 10000; // K-06
export const SESSION_SECONDS = 3600; // K-11 upper bound: the interactive session runs as long as the exporter allows
const LOOKAHEAD_S = 2; // seconds of simulated time kept ready ahead of the playhead
const MAX_RATE = 8; // "max" plays at this multiple while data keeps arriving

// Why the core is not usable, in words for the screen. The server's own message follows in `detail`.
const CAUSES = {
  not_available: "核心沙盒尚未啟用（伺服器沒有提供套件匯出器）。",
  core_unavailable: "找不到 C++ 核心，或核心無法啟動。",
  timeout: "核心沒有在時限內回應。",
  core_exit: "核心異常結束。",
  core_protocol: "核心回傳了無法解讀的內容。",
  session_limit: "同時開啟的核心工作階段已達上限。",
  network: "無法連到 Studio 伺服器。",
  bad_request: "伺服器拒絕了這組設定。",
  session_closed: "核心工作階段已結束。",
  session_done: "模擬已經結束。",
  unknown_session: "找不到這個核心工作階段（可能因閒置被關閉）。",
};

const KIND_LABELS = { demand: "車流", weather: "天氣", signals: "號誌時相", speed_limits: "速限", lane_types: "車種限制", clear_traffic: "清除車流", lane_closures: "車道封閉" };
const tickTime = (tick, step) => Math.round(tick * step * 1e6) / 1e6;
export const kindsLabel = kinds => (kinds ?? []).map(kind => KIND_LABELS[kind] ?? kind).join("、");

export class CoreError extends Error {
  constructor(code, detail, extra = {}) {
    super(`${CAUSES[code] ?? "核心沙盒發生錯誤。"}${detail ? `（${detail}）` : ""}`);
    this.name = "CoreError";
    this.code = code;
    this.detail = detail ?? "";
    this.status = extra.status ?? null;
    this.stderrTail = extra.stderr_tail ?? null;
    this.exitCode = extra.exit_code ?? null;
  }
}

// The keys the server's exporter declares for this scenario (it answers 400 to any other key), plus `rules` when the page holds some.
export function declaredSettings(scenarioId, settings) {
  const scenario = SCENARIOS.find(item => item.id === scenarioId);
  const keys = new Set([...COMMON_SETTINGS, ...(scenario?.settings ?? [])].map(field => field.key));
  const sent = {};
  for (const [key, value] of Object.entries(settings ?? {})) if (keys.has(key) && value !== undefined && value !== null) sent[key] = value;
  if (settings?.rules && typeof settings.rules === "object" && Object.keys(settings.rules).length) sent.rules = settings.rules;
  return sent;
}

export class CoreSandboxSource {
  constructor(scenarioId, settings, { label = "沙盒", fetchFn = (...args) => globalThis.fetch(...args), now = () => performance.now(),
    timeoutMs = REQUEST_TIMEOUT_MS, batchTicks = BATCH_TICKS, durationS = SESSION_SECONDS } = {}) {
    this.kind = "sandbox";
    this.engine = "core";
    this.name = label;
    this.scenarioId = scenarioId;
    this.settings = settings;
    this.scene = null;
    this.sceneSerial = 0;
    this.status = "loading";
    // `settings: "restart"`: applying settings opens a new session with the same seed (U4, V6-09). No seek, no recording, no export.
    this.capabilities = { seek: false, step: true, rate: true, reset: true, settings: "restart", run: false, export: false };
    this.events = [];
    this.metrics = null;
    this.perf = null;
    this.selected = null;
    this.rate = 1;
    this.message = "";
    this.error = null; // CoreError while status is "error"
    this.unmapped = [];
    this.frames = [];
    this.simTime = 0;
    this.sessionId = null;
    this.fetchFn = fetchFn;
    this.now = now;
    this.timeoutMs = timeoutMs;
    this.batchTicks = batchTicks;
    this.durationS = durationS;
    this.generation = 0;
    this.inFlight = null;
    this.done = false;
    this.latestSignals = undefined;
    this.stepS = 0.1;
    // v0.8 live settings: what the server said at open (null when the package has no live_controls), and a mark per change.
    this.live = null;
    this.rulesInfo = null;
    this.onRules = null;
    this.controlMarks = [];
    this.notice = "";
  }

  // --- HTTP ------------------------------------------------------------------------------------

  async call(path, { method = "GET", body } = {}) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), this.timeoutMs);
    try {
      let response;
      try {
        response = await this.fetchFn(`${CORE_API}${path}`, { method, signal: controller.signal,
          ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
      } catch (error) {
        if (error?.name === "AbortError") throw new CoreError("timeout", `${this.timeoutMs} ms`);
        throw new CoreError("network", error?.message);
      }
      let reply = null;
      try { reply = await response.json(); } catch { /* the body may be empty or not JSON */ }
      if (!response.ok) {
        throw new CoreError(reply?.code ?? (response.status === 501 ? "not_available" : response.status === 503 ? "core_unavailable" : "core_exit"),
          reply?.error ?? `HTTP ${response.status}`, { status: response.status, stderr_tail: reply?.stderr_tail, exit_code: reply?.exit_code });
      }
      return reply;
    } finally {
      clearTimeout(timer);
    }
  }

  // --- session ---------------------------------------------------------------------------------

  // Opens a session for `settings`. The running one is left alone until the new one answered; only then is it swapped and closed.
  async open(settings = this.settings) {
    const generation = ++this.generation;
    const previous = this.sessionId;
    this.status = "loading";
    this.error = null;
    let opened;
    try {
      opened = await this.call("/open", { method: "POST", body: { scenarioId: this.scenarioId, settings: declaredSettings(this.scenarioId, settings), durationS: this.durationS } });
    } catch (error) {
      if (generation === this.generation) {
        this.fail(error);
        if (previous) { this.sessionId = null; this.call(`/${previous}`, { method: "DELETE" }).catch(() => {}); } // no session is left running behind the error
      }
      return this;
    }
    if (generation !== this.generation) { // a newer open or a dispose superseded this one
      this.call(`/${opened.id}`, { method: "DELETE" }).catch(() => {});
      return this;
    }
    if (previous) this.call(`/${previous}`, { method: "DELETE" }).catch(() => {});
    this.settings = settings;
    this.sessionId = opened.id;
    // Closing the tab ends the core process now instead of after the idle timeout (K-02); `keepalive` lets the request outlive the page.
    if (!this.onPageHide) {
      this.onPageHide = () => { if (this.sessionId) this.fetchFn(`${CORE_API}/${this.sessionId}`, { method: "DELETE", keepalive: true }).catch(() => {}); };
      globalThis.addEventListener?.("pagehide", this.onPageHide);
    }
    this.unmapped = Array.isArray(opened.unmapped) ? opened.unmapped : [];
    this.scene = opened.scene;
    this.sceneSerial++;
    this.stepS = Number.isFinite(opened.scene?.manifest?.step_ns) ? opened.scene.manifest.step_ns / 1e9 : 0.1;
    this.events = [];
    this.frames = [];
    this.simTime = 0;
    this.controlMarks = [];
    this.done = false;
    this.inFlight = null;
    this.latestSignals = undefined;
    if (opened.frame) this.ingest(opened.frame);
    this.live = opened.live ?? null;
    this.rulesInfo = this.live?.rules_info ?? null;
    this.capabilities = { ...this.capabilities, settings: this.live ? "live" : "restart" };
    if (this.live) this.settings = { ...settings, ...this.live.settings };
    this.controlMarks = (opened.controls ?? []).map(item => ({ time: tickTime(item.tick, this.stepS), label: kindsLabel(item.kinds), restored: true }));
    this.onRules?.(this.rulesInfo);
    this.status = "paused";
    return this;
  }

  fail(error) {
    const failure = error instanceof CoreError ? error : new CoreError("network", error?.message);
    this.status = "error";
    this.error = failure;
    this.message = failure.message;
    this.frames = [];
  }

  // A batch: only one request is in flight; frames are appended in order, so the playhead never outruns the core.
  request(ticks = this.batchTicks) {
    if (this.inFlight) return this.inFlight;
    if (!this.sessionId || this.done || this.status === "error") return Promise.resolve();
    const generation = this.generation;
    const id = this.sessionId;
    const promise = this.call(`/${id}/step`, { method: "POST", body: { ticks: Math.min(ticks, this.batchTicks), action: {} } }).then(reply => {
      if (generation !== this.generation) return;
      for (const frame of reply.frames ?? []) this.ingest(frame);
      for (const item of reply.applied ?? []) this.controlMarks.push({ time: tickTime(item.tick, this.stepS), label: item.label || kindsLabel(item.kinds), id: item.id });
      if (reply.done) this.done = true;
    }).catch(error => {
      if (generation === this.generation) this.fail(error);
    }).finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    return promise;
  }

  ingest(frame) {
    const observation = frame?.observation;
    if (!observation) return;
    const tick = observation.tick ?? 0;
    const time = Number.isFinite(observation.time_ns) ? observation.time_ns / 1e9 : tick * this.stepS;
    this.latestSignals = replaySignals(observation, this.latestSignals);
    const { signals_delta: delta, ...rest } = observation;
    void delta;
    const adapted = { ...rest, signals: this.latestSignals ?? {}, agents: adaptCoreFrame(observation, { scene: this.scene, events: frame.events,
      riders: frame.riders ?? observation.riders, ragdolls: frame.ragdolls ?? observation.ragdolls }) };
    const shorteningTimes = permanentDeformationEnabled(this.scene) ? permanentShorteningTimes(frame.events ?? []) ?? null : undefined;
    this.frames.push({ tick, time, observation: adapted, shorteningTimes });
    for (const raw of frame.events ?? []) {
      const described = describeEvent({ tick, ...raw }, this.scene);
      described.time = time;
      described.position = resolveEventPosition(described, this.scene, adapted);
      this.events.push(described);
    }
    if (this.events.length > 8000) this.events.splice(0, this.events.length - 6000);
  }

  // --- source face -----------------------------------------------------------------------------

  get time() { return this.simTime; }
  get bufferEnd() { return this.frames.at(-1)?.time ?? 0; }
  get duration() { return { start: 0, end: Math.max(this.bufferEnd, this.simTime) }; }
  get stepSeconds() { return this.stepS; }

  advance(dt) {
    if (this.status === "playing") {
      const rate = this.rate === "max" ? MAX_RATE : Number(this.rate) || 1;
      this.simTime = Math.min(this.simTime + dt * rate, this.bufferEnd);
      if (this.done && this.simTime >= this.bufferEnd) this.status = "done";
      else if (this.bufferEnd - this.simTime < LOOKAHEAD_S) this.request();
    }
    // Keep two frames around the playhead for interpolation; the rest is released.
    while (this.frames.length > 2 && this.frames[1].time <= this.simTime) this.frames.shift();
  }

  sample() {
    if (!this.scene || !this.frames.length) return null;
    let index = 0;
    while (index + 1 < this.frames.length && this.frames[index + 1].time <= this.simTime) index++;
    const current = this.frames[index];
    const next = this.frames[index + 1] ?? current;
    const alpha = next === current ? 0 : Math.min(1, Math.max(0, (this.simTime - current.time) / (next.time - current.time)));
    const observation = interpolateObservation(current.observation, next === current ? null : next.observation, alpha, this.stepS, next.shorteningTimes);
    signalVehicles(observation, this.scene.map);
    return { scene: this.scene, sceneKey: `sandbox:${this.sceneSerial}`, observation, tick: current.tick };
  }

  details() { return null; } // core rows already carry every field the inspector reads
  select(id) { this.selected = id ? { id } : null; }

  play() {
    if (this.status === "paused") this.status = "playing";
    else if (this.status === "done") { /* the session is over; reset opens a new one */ }
  }

  pause() { if (this.status === "playing") this.status = "paused"; }

  // One tick forward. Backwards is not possible: the core session only runs forward (no seek, capabilities.seek is false).
  async step(direction = 1) {
    if (direction < 0 || this.status === "error" || this.status === "loading") return;
    this.pause();
    let target = this.frames.find(item => item.time > this.simTime + 1e-9);
    if (!target) {
      await this.request(1);
      target = this.frames.find(item => item.time > this.simTime + 1e-9);
    }
    if (target) this.simTime = target.time;
    if (this.done && this.simTime >= this.bufferEnd) this.status = "done";
  }

  seek() {}
  live() {}
  run() {}
  setRate(rate) { this.rate = rate; }
  setDisplayInterval() {}
  setRecording() {}
  watchLaneStats() {}
  // --- live changes (v0.8) -----------------------------------------------------------------------

  get liveKeys() { return this.live?.live_keys ?? []; }
  get restartKeys() { return this.live?.restart_keys ?? {}; }
  get disabledTools() { return this.live?.disabled_tools ?? {}; }

  // Sends one change to the session. The server queues it for the next tick the core runs, so it takes effect after the frames already
  // computed ahead of the playhead (about LOOKAHEAD_S seconds); a mark appears on the timeline when the core has taken it.
  async change(body) {
    if (!this.live || !this.sessionId || this.status === "error") {
      this.message = "核心沙盒還沒有連上，不能即時修改；請用「套用並重新開始」。";
      return null;
    }
    const generation = this.generation;
    let reply;
    try {
      reply = await this.call(`/${this.sessionId}/controls`, { method: "POST", body });
    } catch (error) {
      if (generation === this.generation) this.message = error instanceof CoreError ? error.message : "即時修改失敗。";
      return null;
    }
    if (generation !== this.generation) return null;
    if (reply.settings) this.settings = { ...this.settings, ...reply.settings };
    if (reply.rules_info) { this.rulesInfo = reply.rules_info; this.live = { ...this.live, rules_info: reply.rules_info }; this.onRules?.(reply.rules_info); }
    if (reply.rejected?.length) this.message = reply.rejected.map(item => item.reason).join("；");
    else if (reply.queued) this.notice = `已送出「${reply.label}」，在已算好的畫面之後生效。`;
    if (reply.queued && this.status === "paused") this.request(1); // a paused run still takes the change on its next tick
    return reply;
  }

  setLive(values) { return this.change({ settings: values }); }
  applyRules(patch) { return this.change({ rules: patch }); }
  replaceRules(rules) { return this.change({ replaceRules: rules }); }
  clearTraffic() { return this.change({ clearTraffic: true }); }

  // Apply settings: a new session with the same seed (unless the new settings carry another); the running one stays until it answers.
  async reset(settings = this.settings) {
    const seed = settings?.seed ?? this.settings?.seed;
    await this.open(seed === undefined ? settings : { ...settings, seed });
    return this;
  }

  exportJsonl() { return Promise.reject(new Error("核心沙盒不提供匯出。")); }

  dispose() {
    globalThis.removeEventListener?.("pagehide", this.onPageHide);
    this.onPageHide = null;
    this.generation++;
    const id = this.sessionId;
    this.sessionId = null;
    this.frames = [];
    if (id) this.call(`/${id}`, { method: "DELETE" }).catch(() => {});
  }
}

// Opens the first session. A core that cannot answer does not reject: the source comes back in status "error" so the screen can show
// why, and nothing else is started in its place.
export async function openCoreSandbox(scenarioId, settings, options = {}) {
  const source = new CoreSandboxSource(scenarioId, settings, options);
  return source.open(settings);
}
