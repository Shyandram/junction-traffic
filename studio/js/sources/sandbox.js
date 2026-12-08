// Sandbox source: the engine runs in a Web Worker; this side decodes packed frames, keeps agent objects
// between frames (no per-frame garbage for large scenes) and interpolates between the last two packets.
import { describeEvent } from "./common.js";
import { angleLerp } from "../render/math.js";
import { LYING_BOUNDS } from "../../sandbox/rider.js";

const FIELDS = 13; // keep in sync with sandbox-worker.js
const NO_PASSENGERS = Object.freeze([]);
const MANEUVERS = ["", "swerve", "filter", "pass_oncoming", "yield_oncoming", "pull_over", "return"];
const MANEUVER_OBJECTS = MANEUVERS.map(type => (type ? { type } : null));
// Same table as sandbox-worker.js.
const WAITS = ["", "signal", "queue", "yield", "box", "stop_sign", "crosswalk", "meeting", "blocked", "oncoming", "pedestrian",
  "single_lane_control", "police"]; // 11, 12: held by a flagger or an officer (G19); 4 bits, so at most 16 codes
const DAMAGE_STEP = 0.05; // m per unit, 4 bits per zone, bit 16 = disabled
const SKID_LIMIT = 600;

// Crush depth per zone in metres (what the renderer deforms by) and the disabled flag.
function decodeDamage(value, into) {
  if (!value) return null;
  const damage = into ?? {};
  damage.front = (value % 16) * DAMAGE_STEP;
  damage.rear = (Math.floor(value / 16) % 16) * DAMAGE_STEP;
  damage.left = (Math.floor(value / 256) % 16) * DAMAGE_STEP;
  damage.right = (Math.floor(value / 4096) % 16) * DAMAGE_STEP;
  damage.disabled = value >= 65536;
  damage.crush_m = { front: damage.front, rear: damage.rear, left: damage.left, right: damage.right };
  return damage;
}

export class SandboxSource {
  constructor(scenarioId, settings, { scene = null, label = "沙盒" } = {}) {
    this.kind = "sandbox";
    this.name = label;
    this.scenarioId = scenarioId;
    this.settings = settings;
    this.scene = null;
    this.sceneSerial = 0;
    this.status = "loading";
    this.capabilities = { seek: true, step: true, rate: true, reset: true, settings: true, run: true, export: true };
    this.events = [];
    this.metrics = null;
    this.perf = null;
    this.packets = [];
    this.pool = new Map();
    this.skidStrokes = new Map(); // id → { points, width, time }
    this.skidList = null;
    this.skidListAt = -Infinity;
    this.selected = null;
    this.rate = 1;
    this.message = "";
    this.worker = new Worker(new URL("./sandbox-worker.js", import.meta.url), { type: "module" });
    this.ready = new Promise((resolve, reject) => {
      this.resolveReady = resolve;
      this.rejectReady = reject;
    });
    this.worker.onmessage = event => this.receive(event.data);
    this.worker.onerror = event => {
      this.status = "error";
      this.message = event.message || "沙盒執行緒錯誤";
      this.rejectReady?.(new Error(this.message));
    };
    this.worker.postMessage({ type: "create", scenarioId, settings, scene });
  }

  receive(message) {
    if (message.type === "scene") {
      this.scene = message.scene;
      this.sceneSerial++;
      this.settings = message.settings;
      this.events = [];
      this.packets = [];
      this.pool.clear();
      this.skidStrokes.clear();
      this.skidList = null;
      this.status = "paused";
      this.resolveReady?.(this);
      return;
    }
    if (message.type === "error") {
      this.message = message.message;
      this.status = "error";
      console.error(message.stack);
      this.rejectReady?.(new Error(message.message));
      return;
    }
    if (message.type === "export") {
      this.onExport?.(message.text);
      return;
    }
    if (message.type === "rules") {
      this.rulesInfo = message.info;
      this.rules = message.info.rules;
      this.onRules?.(message.info);
      return;
    }
    if (message.type !== "frame") return;
    // A page and worker from different versions (page not reloaded after an update) would misread every agent.
    if (message.fields !== FIELDS) {
      this.status = "error";
      this.message = "畫面與沙盒執行緒版本不一致，請重新整理頁面（Ctrl+R）。";
      this.rejectReady?.(new Error(this.message));
      return;
    }
    message.received = performance.now();
    const last = this.packets.at(-1);
    if (last && (message.review !== last.review || message.time < last.time || message.time - last.time > 1.0)) this.packets = [];
    this.packets.push(message);
    if (this.packets.length > 2) this.packets.shift();
    this.metrics = message.metrics;
    this.perf = message.perf;
    if (message.laneStats) this.laneStats = message.laneStats;
    this.review = message.review;
    if (!message.review) this.selected = message.selected ?? null;
    this.status = message.perf.playing ? "playing" : message.perf.simTime > 0 ? "paused" : "paused";
    for (const raw of message.events ?? []) {
      const described = describeEvent(raw);
      described.time = raw.time;
      this.events.push(described);
    }
    if (this.events.length > 8000) this.events.splice(0, this.events.length - 6000);
    if (message.skids?.length) {
      for (const stroke of message.skids) {
        this.skidStrokes.delete(stroke.id); // re-insert so the map stays ordered by last change
        this.skidStrokes.set(stroke.id, stroke);
      }
      for (const id of this.skidStrokes.keys()) {
        if (this.skidStrokes.size <= SKID_LIMIT) break;
        this.skidStrokes.delete(id);
      }
      this.skidList = null;
    }
  }

  // Skid marks for the renderer: [{ points, width, age (s) }], rebuilt on change or every few seconds.
  skids(time) {
    if (!this.skidStrokes.size) return null;
    if (this.skidList && time - this.skidListAt < 4 && time >= this.skidListAt) return this.skidList;
    this.skidListAt = time;
    this.skidList = [...this.skidStrokes.values()].map(stroke => ({ points: stroke.points, width: stroke.width,
      age: Math.max(0, time - stroke.time) }));
    return this.skidList;
  }

  get time() {
    return this.packets.at(-1)?.time ?? 0;
  }

  get duration() {
    return { start: this.perf?.recordedFrom ?? 0, end: Math.max(this.perf?.recordedTo ?? 0, this.perf?.simTime ?? 0) };
  }

  get stepSeconds() {
    return 0.05;
  }

  advance() {}

  sample() {
    if (!this.scene || !this.packets.length) return null;
    const [first, second] = this.packets.length === 2 ? this.packets : [null, this.packets[0]];
    let alpha = 1;
    if (first) {
      const interval = Math.max(16, second.received - first.received);
      alpha = Math.min(1, (performance.now() - second.received) / interval);
    }
    const previous = new Map();
    if (first && alpha < 1) for (let i = 0; i < first.ids.length; i++) previous.set(first.ids[i], i);
    const agents = [];
    const seen = new Set();
    const p = second.packed;
    for (let i = 0; i < second.ids.length; i++) {
      const id = second.ids[i];
      const o = i * FIELDS;
      let agent = this.pool.get(id);
      if (!agent) {
        agent = { id, type: second.types[i], position_m: [0, 0, 0], valid: true };
        this.pool.set(id, agent);
      }
      seen.add(id);
      let x = p[o], y = p[o + 1], z = p[o + 2], yaw = p[o + 3], speed = p[o + 9];
      const j = previous.get(id);
      if (j !== undefined) {
        const q = first.packed;
        const k = j * FIELDS;
        if (Math.abs(q[k] - x) + Math.abs(q[k + 1] - y) < 30) {
          x = q[k] + (x - q[k]) * alpha;
          y = q[k + 1] + (y - q[k + 1]) * alpha;
          z = q[k + 2] + (z - q[k + 2]) * alpha;
          yaw = angleLerp(q[k + 3], yaw, alpha);
          speed = q[k + 9] + (speed - q[k + 9]) * alpha;
        }
      }
      agent.position_m[0] = x;
      agent.position_m[1] = y;
      agent.position_m[2] = z;
      agent.yaw_rad = yaw;
      agent.variant = second.variants?.[i] ?? null;
      agent.variant_fallback = second.variantFallbacks?.[i] ?? null;
      agent.rider_variant = second.riderVariants?.[i] ?? null;
      agent.passenger_variants = second.passengerVariants?.[i] ?? NO_PASSENGERS;
      agent.length_m = p[o + 4];
      agent.width_m = p[o + 5];
      agent.height_m = p[o + 6] || undefined;
      agent.pitch_rad = p[o + 7];
      agent.roll_rad = p[o + 8];
      agent.speed = speed;
      agent.speed_mps = speed;
      agent.lateral_offset_m = p[o + 10];
      const flags = p[o + 11] % 256;
      agent.brake = (flags & 1) !== 0;
      agent.behavior = flags & 2 ? "collided" : undefined;
      agent.contact = (flags & 2) !== 0;
      agent.distracted = (flags & 4) !== 0;
      agent.aggressive = (flags & 8) !== 0;
      agent.roadside_stop_kind = flags & 16 ? "parked" : undefined;
      agent.indicator = flags & 32 ? "left" : flags & 64 ? "right" : null;
      agent.waiting = (flags & 128) !== 0;
      agent.maneuver = MANEUVER_OBJECTS[Math.floor(p[o + 11] / 256) % 16] ?? null;
      agent.wait_reason = WAITS[Math.floor(p[o + 11] / 4096) % 16] || null;
      // Crash rider state (sandbox-worker.js riderCode): a motorcycle without its rider, or a rider lying down.
      const rider = Math.floor(p[o + 11] / 65536);
      agent.rider_separated = rider === 1 || undefined;
      agent.body_bounds_m = rider === 2 ? LYING_BOUNDS : undefined;
      const extra = second.extras?.[id];
      agent.rider_outcome = extra?.rider_outcome;
      agent.source_vehicle_id = extra?.source_vehicle_id;
      agent.rider_role = extra?.rider_role;
      if (extra?.behavior) agent.behavior = extra.behavior;
      agent.damage = decodeDamage(p[o + 12], agent.damage);
      agents.push(agent);
    }
    if (this.pool.size > agents.length * 2 + 200) for (const id of this.pool.keys()) if (!seen.has(id)) this.pool.delete(id);
    const observation = {
      tick: second.tick, time_ns: second.time * 1e9, agents, signals: second.signals ?? {},
      closed_lane_ids: second.closed ?? [], weather: second.weather ?? this.lastWeather ?? null,
      skids: this.skids(second.time),
      directors: second.directors ?? null,
    };
    if (second.weather) this.lastWeather = second.weather;
    return { scene: this.scene, sceneKey: `sandbox:${this.sceneSerial}`, observation, tick: second.tick };
  }

  // Detailed record of the selected agent (live head only), merged with the decoded pose.
  details(id) {
    return this.selected?.id === id ? this.selected : null;
  }

  select(id) { this.worker.postMessage({ type: "select", id }); }
  play() { this.worker.postMessage({ type: "play" }); this.status = "playing"; }
  pause() { this.worker.postMessage({ type: "pause" }); this.status = "paused"; }
  step(direction = 1) {
    if (direction < 0) this.seek(this.time - 0.1);
    else this.worker.postMessage({ type: "step", count: 1 });
  }
  seek(time) { this.worker.postMessage({ type: "seek", time }); }
  live() { this.worker.postMessage({ type: "live" }); }
  run(seconds) { this.worker.postMessage({ type: "run", seconds }); }
  setRate(rate) { this.rate = rate; this.worker.postMessage({ type: "rate", rate }); }
  setDisplayInterval(ms) { this.worker.postMessage({ type: "display", interval: ms }); }
  setRecording(every, budgetMB) { this.worker.postMessage({ type: "record", every, budgetMB }); }
  // Traffic rules from the toolbar (kept across resets of the same scene).
  applyRules(patch) { this.worker.postMessage({ type: "rules", patch }); }
  replaceRules(rules) { this.worker.postMessage({ type: "rules", replace: true, rules }); }
  clearTraffic() { this.worker.postMessage({ type: "clearTraffic" }); }
  setLive(settings) {
    this.settings = { ...this.settings, ...settings };
    this.worker.postMessage({ type: "liveSettings", settings });
  }
  watchLaneStats(on) { this.worker.postMessage({ type: "laneStats", on }); if (!on) this.laneStats = null; }

  reset(settings = this.settings) {
    settings = { ...settings, rules: this.rules ?? settings.rules ?? null };
    this.settings = settings;
    this.status = "loading";
    this.worker.postMessage({ type: "create", scenarioId: this.scenarioId, settings, scene: this.sceneInput });
    return new Promise(resolve => {
      const check = () => (this.status !== "loading" ? resolve(this) : setTimeout(check, 30));
      check();
    });
  }
  exportJsonl() {
    return new Promise(resolve => {
      this.onExport = text => { this.onExport = null; resolve(text); };
      this.worker.postMessage({ type: "export" });
    });
  }
  dispose() { this.worker.terminate(); }
}

// The sandbox is the display-only source on the C++ core (v0.6 T13, decision U2): any `engine` option is ignored, the worker below is never
// started from the UI, and a core that does not answer shows an error and never falls back.
// The one exception is the static site (GitHub Pages), which has no server and so no core: there the early JavaScript engine runs in
// the worker, labelled as such on screen. That page is the only place this branch runs (the export sets the meta tag).
export async function openSandbox(scenarioId, settings, options = {}) {
  if (typeof document !== "undefined" && document.querySelector('meta[name="junction-mode"]')?.content === "static") {
    const source = new SandboxSource(scenarioId, settings, options);
    source.sceneInput = options.scene ?? null;
    await source.ready;
    return source;
  }
  return (await import("./core-sandbox.js")).openCoreSandbox(scenarioId, settings, options);
}
