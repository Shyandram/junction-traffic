// A person drives one car of a run at a real place (studio/place-drive.mjs). One tick per request with one request on the way, so a
// control takes effect at once and the panel belongs to the drawn frame. When ticks come back slower than real time the clock slows
// (no tick is skipped) and `behind` says so.
import { stepSpeed } from "../units.js";
import { changeText } from "../drive-info.js";
import { pedalsControl, standardPad, violationText } from "../drive-pedals.js";
import { CoreError, CoreSandboxSource } from "./core-sandbox.js";

export const DRIVE_API = "/studio-api/place-drive";
export const MAX_TARGET_MPS = 33.4; // studio/place-drive.mjs LIMITS
export const PEDAL = Object.freeze({ accelerate: 2, brake: -4 });
export const MAX_OFFSET_M = 1.5; // more than any lane leaves a car; the core holds it inside the lane
const KEPT = 40; // observations kept by tick

async function driveCall(path, { method, body, fetchFn = (...args) => globalThis.fetch(...args) } = {}) {
  const response = await fetchFn(`${DRIVE_API}${path}`, { method: method ?? (body === undefined ? "GET" : "POST"),
    ...(body === undefined ? {} : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }) });
  const reply = await response.json().catch(() => null);
  if (!response.ok) throw new Error(reply?.error ?? `HTTP ${response.status}`);
  return reply;
}

export const driveEnds = (run, { traffic, ...options } = {}) => driveCall("/ends", { ...options, body: { run, ...(traffic && { traffic }) } });

export class PlaceDriveSource extends CoreSandboxSource {
  constructor(opened, origin, { label, ...options } = {}) {
    super("place", {}, { label, ...options });
    this.kind = "place-drive";
    this.origin = origin; // { run, osm } of the replay it came from
    this.osm = origin.osm;
    this.capabilities = { ...this.capabilities, settings: "none", reset: true, rate: false };
    this.driveId = opened.id;
    this.radar = opened.radar;
    this.pedals = opened.level === "pedals"; // steering wheel and pedals, for the whole drive
    this.keys = new Set(); // what is held at the pedals level
    this.steer = 0; // the wheel as last sent
    this.violations = []; // { text, time }
    this.scene = opened.scene;
    this.sceneSerial = 1;
    this.stepS = Number.isFinite(opened.scene?.manifest?.step_ns) ? opened.scene.manifest.step_ns / 1e9 : 0.1;
    this.observations = new Map();
    this.control = { mode: "auto" }; // the core drives until the person touches something
    this.held = null; // "accelerate" | "brake" while a pedal is down
    this.offset = 0; // where in the lane the person wants the car, left positive; held until put back
    this.zone = null; // a lane change asked for and not yet sent
    this.applied = null; // what the core did with the last controls
    this.said = null; // { text, time } of the core's last answer to a lane change
    this.end = null;
    this.saved = null;
    this.behind = false;
    this.pace = []; // [real ms, sim s] of the last answers while playing
    this.wanted = 0; // where the wall clock would have the run by now
    this.drawnAt = null;
    this.take(opened);
    this.simTime = this.frames[0]?.time ?? 0;
    this.startTime = this.simTime;
    this.status = "paused";
    this.onPageHide = () => this.close(true);
    globalThis.addEventListener?.("pagehide", this.onPageHide);
  }

  take(reply) {
    if (reply.frame) this.ingest(reply.frame);
    if (reply.obs?.ego && reply.frame) { // the last tick of a drive can be without the car: what was said of it stays
      this.observations.set(reply.frame.observation.tick, reply.obs);
      if (this.observations.size > KEPT) this.observations.delete(this.observations.keys().next().value);
    }
    if (reply.applied) {
      this.applied = reply.applied;
      const text = changeText(reply.applied.lane_change_request);
      if (text) this.said = { text, time: this.frames.at(-1)?.time ?? 0 };
    }
    for (const type of reply.violations ?? []) this.violations.push({ text: violationText(type), time: this.frames.at(-1)?.time ?? 0 });
    if (reply.end) this.end = reply.end.reason;
  }

  // What the panel says: the port observation of the frame on screen.
  get information() {
    // Asked for on every drawn frame: the frame is found, not sampled again.
    const tick = this.frames.findLast(frame => frame.time <= this.simTime)?.tick;
    return this.observations.get(tick) ?? [...this.observations.values()].at(-1) ?? null;
  }

  get speed() { return this.information?.ego?.speed_mps ?? 0; }

  // --- controls ---------------------------------------------------------------------------------

  setTarget(speedMps) {
    this.held = null;
    this.control = { mode: "target", speed_mps: Math.min(MAX_TARGET_MPS, Math.max(0, speedMps)) };
  }

  // One press of − or ＋ from the target, or from the speed of the moment when the person had none. `country` sets the unit of
  // the five.
  nudge(way, country) {
    const from = this.control.mode === "target" ? this.control.speed_mps : this.speed;
    this.setTarget(stepSpeed(from, Math.sign(way), country, this.information?.route?.speed_limit_mps));
  }

  press(pedal) {
    if (!(pedal in PEDAL)) return;
    this.held = pedal;
    this.control = { mode: "pedal", accel_mps2: PEDAL[pedal] };
  }

  // Letting a pedal go keeps the speed the car has then.
  release(pedal = this.held) {
    if (!this.held || pedal !== this.held) return;
    this.setTarget(this.speed);
  }

  changeLane(zone) {
    this.zone = zone;
    this.said = null;
  }

  // A quarter of a metre at a time. Pushing further than the core let it go adds nothing, so one press back moves back.
  nudgeOffset(delta) {
    const got = this.applied?.requested_lateral_offset_m;
    if (Number.isFinite(got) && got !== 0 && Math.sign(delta) === Math.sign(this.offset) && Math.abs(this.offset) > Math.abs(got) + 0.01) return;
    this.offset = Math.min(MAX_OFFSET_M, Math.max(-MAX_OFFSET_M, this.offset + delta));
  }

  centre() { this.offset = 0; }

  handBack() {
    this.offset = 0;
    this.zone = null;
    this.held = null;
    this.control = { mode: "auto" };
  }

  // --- running -----------------------------------------------------------------------------------

  request() {
    if (this.inFlight) return this.inFlight;
    if (!this.driveId || this.end || this.status === "error") return Promise.resolve();
    const generation = this.generation;
    let control = { ...this.control, ...(this.offset && { offset_m: this.offset }), ...(this.zone && { lane_change: this.zone }) };
    if (this.pedals) {
      const pad = standardPad(globalThis.navigator?.getGamepads?.());
      control = pedalsControl(this.steer, this.keys, pad, this.stepS, this.speed);
      this.steer = control.steer_rad;
    }
    this.zone = null;
    const promise = driveCall(`/${this.driveId}/step`, { body: { control }, fetchFn: this.fetchFn }).then(reply => {
      if (generation !== this.generation) return;
      this.take(reply);
    }).catch(error => {
      if (generation === this.generation) this.fail(error);
    }).finally(() => {
      if (this.inFlight === promise) this.inFlight = null;
    });
    this.inFlight = promise;
    // A slow screen draws less often than the run ticks: ask on until the run is where the clock is.
    promise.then(() => {
      if (generation === this.generation && this.status === "playing" && this.bufferEnd < this.wanted) this.request();
    });
    return promise;
  }

  // The server let the drive go or cannot be reached: what was last seen stays on screen (the sandbox's fail() blanks it).
  fail(error) {
    this.lost = this.message = error.message;
    this.held = null;
    this.status = "error";
  }

  // Real time by the source's own clock (main.js clamps the frame's dt), at most half a second ahead of what is drawn.
  advance() {
    const at = this.now();
    if (this.status === "playing") {
      const passed = this.drawnAt === null ? 0 : Math.max(0, at - this.drawnAt) / 1000;
      this.wanted = Math.min(Math.max(this.wanted, this.simTime) + passed, this.simTime + 0.5);
      this.simTime = Math.min(this.wanted, this.bufferEnd);
      if (this.end && this.simTime >= this.bufferEnd) this.status = "done";
      else if (this.bufferEnd < this.wanted + this.stepS * 0.5) this.request();
      this.measure(at);
    }
    this.drawnAt = at;
    while (this.frames.length > 2 && this.frames[1].time <= this.simTime) this.frames.shift();
  }

  // Slower than real time: less than 90 % of the wall clock over the last few seconds of playing.
  measure(at) {
    this.pace.push([at, this.simTime]);
    while (this.pace.length > 2 && at - this.pace[0][0] > 3000) this.pace.shift();
    const [first, from] = this.pace[0];
    this.ratio = at - first > 0 ? (this.simTime - from) / ((at - first) / 1000) : 1;
    this.behind = at - first > 1500 && this.ratio < 0.9;
  }

  play() {
    if (this.status !== "paused") return;
    this.pace = [];
    this.wanted = this.simTime;
    this.drawnAt = null;
    this.status = "playing";
  }

  // The pedals level: what is held goes with every step until let go.
  hold(name) { this.keys.add(name); }
  letGo(name) { this.keys.delete(name); }

  pause() {
    if (this.status !== "playing") return;
    this.keys.clear();
    this.release();
    this.behind = false;
    this.status = "paused";
  }

  // One file for one drive: saving again with nothing driven since gives the same one.
  async save() {
    const tick = this.frames.at(-1)?.tick;
    if (this.saved && tick === this.savedTick) return this.saved;
    this.saved = (await driveCall(`/${this.driveId}/save`, { body: {}, fetchFn: this.fetchFn })).name;
    this.savedTick = tick;
    return this.saved;
  }

  get duration() { return { start: this.startTime, end: Math.max(this.bufferEnd, this.simTime) }; }
  setRate() {}
  reset() { return Promise.resolve(this); } // main.js goes back to the replay instead
  open() { return Promise.reject(new CoreError("bad_request", "駕駛不能重新開始。")); }

  close(leaving = false) {
    const id = this.driveId;
    this.driveId = null;
    if (id) this.fetchFn(`${DRIVE_API}/${id}`, { method: "DELETE", ...(leaving && { keepalive: true }) }).catch(() => {});
  }

  dispose() {
    globalThis.removeEventListener?.("pagehide", this.onPageHide);
    this.generation++;
    this.frames = [];
    this.close();
  }
}

// Asks the server to make the car ready (the place is warmed up first, which takes a while). `signal` cancels.
export async function openPlaceDrive(body, { osm = null, signal, label, onStep, pollMs = 500, fetchFn = (...args) => globalThis.fetch(...args) } = {}) {
  const { jobId } = await driveCall("/start", { body, fetchFn });
  const cancel = (leaving = false) => fetchFn(`${DRIVE_API}/${jobId}`, { method: "DELETE", ...(leaving && { keepalive: true }) }).catch(() => {});
  // Until the source takes over (and watches the page itself), a page that closes takes the drive being made ready with it.
  const onPageHide = () => cancel(true);
  globalThis.addEventListener?.("pagehide", onPageHide);
  try {
    for (;;) {
      if (signal?.aborted) {
        await cancel();
        return null;
      }
      const job = await driveCall(`/jobs/${jobId}`, { fetchFn });
      if (job.status === "failed") throw new Error(job.error);
      if (job.step) onStep?.(job.step);
      if (job.status === "done") return new PlaceDriveSource(job.opened, { run: body.run, osm }, { label, fetchFn });
      await new Promise(resolve => setTimeout(resolve, pollMs));
    }
  } catch (error) {
    await cancel();
    throw error;
  } finally {
    globalThis.removeEventListener?.("pagehide", onPageHide);
  }
}
