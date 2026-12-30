// Live core session through the studio proxy (/core/api/...), HTTP protocol v1.
import { attachBodies } from "./core-frame-adapter.js";
import { describeEvent, interpolateObservation, resolveEventPosition } from "./common.js";
import { permanentDeformationEnabled, permanentShorteningTimes } from "../crush.js";
import { signalVehicles } from "./vehicle-lights.js";

export class LiveSource {
  constructor(base = "/core") {
    this.kind = "live";
    this.base = base;
    this.name = "核心即時";
    this.scene = null;
    this.state = null;
    this.frames = []; // last two { observation, received }
    this.events = [];
    this.status = "loading";
    this.capabilities = { seek: false, step: true, rate: false, reset: true, settings: true };
    this.busy = false;
    this.closed = false;
    this.message = "";
    this.sceneIndex = 0;
    // Event catch-up (GET /api/events?since=): null = unknown, true = available, false = older core.
    this.eventsEndpoint = null;
    this.eventCursor = 0;
    this.eventGap = false;
  }

  // Pull every event since the cursor so steps skipped between polls still reach the panel.
  async catchUpEvents() {
    if (this.eventsEndpoint === false || !this.state) return;
    const { session_id, generation } = this.state;
    const query = `since=${this.eventCursor}&session_id=${encodeURIComponent(session_id ?? "")}&generation=${encodeURIComponent(generation ?? "")}`;
    try {
      const reply = await this.request(`/api/events?${query}`);
      this.eventsEndpoint = true;
      if (reply.truncated) this.eventGap = true;
      const latest = this.frames.at(-1)?.observation;
      const stepSeconds = this.stepSeconds;
      for (const event of reply.events ?? []) {
        const tick = event.tick ?? reply.last_tick;
        const described = describeEvent({ ...event, tick }, this.scene);
        described.time = tick * stepSeconds;
        // Without coordinates, the newest frame's positions are only valid for that same step.
        described.position = resolveEventPosition(described, this.scene, latest && tick === latest.tick ? latest : null);
        this.events.push(described);
      }
      if (Number.isFinite(reply.last_tick)) this.eventCursor = reply.last_tick;
    } catch (error) {
      if (error.status === 404) this.eventsEndpoint = false;
      else if (error.status === 409) {
        // Reset or restart: resynchronise and restart the cursor from the new state.
        if (error.state) this.accept(error.state, true);
        // The log is fetched again from the start, so drop what is there instead of appending duplicates.
        this.events = [];
        this.eventCursor = 0;
      }
    }
  }

  async request(path, options = {}) {
    const response = await fetch(this.base + path, { ...options, signal: AbortSignal.timeout(5000) });
    const body = await response.json().catch(() => ({}));
    if (response.ok) return body;
    throw Object.assign(new Error(body.error || `核心回應 ${response.status}`), { status: response.status, state: body.state });
  }

  async connect() {
    const snapshot = await this.request("/api/session");
    if (snapshot.scene?.protocol_version !== 1) throw new Error("無法辨識核心場景協定。");
    this.scene = snapshot.scene;
    this.sceneIndex++;
    this.accept(snapshot.state, true);
    this.poll();
  }

  accept(state, force = false) {
    if (!state || state.protocol_version !== 1) return;
    const previous = this.state;
    if (!force && previous && state.session_id === previous.session_id && state.revision < previous.revision) return;
    const sceneChanged = previous && (state.session_id !== previous.session_id || state.generation !== previous.generation ||
      state.scene_revision !== previous.scene_revision);
    this.state = state;
    // A reset or new scene starts a fresh event log (a new array, so consumers keyed on it start over too).
    if (sceneChanged) { this.events = []; this.eventCursor = 0; }
    this.status = { running: "playing", paused: "paused", completed: "done", faulted: "error" }[state.status] ?? "paused";
    if (state.fault) this.message = state.fault;
    const observation = state.frame?.observation;
    if (!observation) return sceneChanged;
    const last = this.frames.at(-1);
    if (!last || observation.tick !== last.observation.tick || sceneChanged) {
      if (sceneChanged || (last && observation.tick < last.observation.tick)) this.frames = [];
      const events = [...(state.frame.events ?? []), ...(observation.events ?? [])];
      // Riders and struck bodies reach a live session by the same path as a replay (core-frame-adapter.js).
      const attached = observation.riders || observation.ragdolls ? { ...observation, agents: attachBodies(observation.agents ?? [], observation) } : observation;
      this.frames.push({ observation: attached, received: performance.now(), shorteningTimes: permanentShorteningTimes(events) });
      if (this.frames.length > 2) this.frames.shift();
      // With the catch-up endpoint the panel takes events from there only (merging both duplicates the newest step).
      if (this.eventsEndpoint !== false) return sceneChanged;
      for (const event of events) {
        const described = describeEvent({ tick: observation.tick, ...event }, this.scene);
        described.time = observation.time_ns / 1e9;
        described.position = resolveEventPosition(described, this.scene, observation);
        this.events.push(described);
      }
    }
    return sceneChanged;
  }

  async poll() {
    if (this.closed) return;
    try {
      if (!this.busy) {
        const state = await this.request("/api/state");
        const sceneChanged = this.accept(state);
        if (sceneChanged) {
          const snapshot = await this.request("/api/session");
          this.scene = snapshot.scene;
          this.sceneIndex++;
          this.frames = [];
          this.accept(snapshot.state, true);
        }
        await this.catchUpEvents();
        this.message = this.state?.fault ?? (this.eventGap ? "事件紀錄有缺口（核心只保留最近 512 步）。" : "");
        this.eventGap = false;
      }
    } catch (error) {
      this.message = "與核心服務的連線中斷，正在重試。";
    }
    setTimeout(() => this.poll(), this.status === "playing" ? 90 : 400);
  }

  async command(action, options = {}) {
    if (!this.state || this.busy) return;
    this.busy = true;
    try {
      const { session_id, revision } = this.state;
      const state = await this.request("/api/command", {
        method: "POST", headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ action, session_id, revision, ...options }),
      });
      if (this.accept(state, true)) {
        const snapshot = await this.request("/api/session");
        this.scene = snapshot.scene;
        this.sceneIndex++;
        this.frames = [];
        this.accept(snapshot.state, true);
      }
      this.message = "";
    } catch (error) {
      if (error.status === 409 && error.state) {
        this.accept(error.state, true);
        this.message = "其他介面已變更控制，畫面已同步，請再試一次。";
      } else {
        this.message = error.message;
      }
    } finally {
      this.busy = false;
    }
  }

  get stepSeconds() {
    const ns = this.scene?.manifest?.step_ns;
    return Number.isFinite(ns) ? ns / 1e9 : 0.1;
  }

  get time() {
    return (this.frames.at(-1)?.observation.time_ns ?? 0) / 1e9;
  }

  get settings() {
    return this.state?.settings ?? {};
  }

  advance() {}

  sample() {
    if (!this.scene || !this.frames.length) return null;
    const [first, second] = this.frames;
    let observation;
    if (!second) observation = interpolateObservation(null, first.observation, 1, this.stepSeconds);
    else {
      const interval = Math.max(50, second.received - first.received);
      const alpha = Math.min(1, (performance.now() - second.received) / interval);
      const shorteningTimes = permanentDeformationEnabled(this.scene) ? second.shorteningTimes ?? null : undefined;
      observation = interpolateObservation(first.observation, second.observation, alpha, this.stepSeconds, shorteningTimes);
    }
    signalVehicles(observation, this.scene.map);
    return { scene: this.scene, sceneKey: `live:${this.state?.session_id}:${this.sceneIndex}`, observation,
      tick: this.frames.at(-1).observation.tick };
  }

  play() { return this.command("play"); }
  pause() { return this.command("pause"); }
  step() { return this.command("step"); }
  reset(options) { return this.command("reset", options); }
  setRate() {}
  seek() {}

  dispose() {
    this.closed = true;
  }
}
