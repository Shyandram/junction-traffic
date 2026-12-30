// A replay of an imported place carried on from the moment on screen, so a lane can be closed while it goes (studio/place-live.mjs).
// It steps through a core session like the core sandbox does; the only change it can send is closing or reopening a lane.
import { CORE_API, CoreError, CoreSandboxSource } from "./core-sandbox.js";

export const PLACE_API = "/studio-api/place-live";

export class PlaceLiveSource extends CoreSandboxSource {
  // `opened` is what the server gave for the job; `origin` is the replay it came from ({ run, osm }).
  constructor(opened, origin, { label, ...options } = {}) {
    super("place", {}, { label, ...options });
    this.kind = "place-live";
    this.origin = origin;
    this.runName = origin.run;
    this.osm = origin.osm;
    this.capabilities = { ...this.capabilities, settings: "none", reset: true };
    this.sessionId = opened.id;
    this.scene = opened.scene;
    this.sceneSerial = 1;
    this.stepS = Number.isFinite(opened.scene?.manifest?.step_ns) ? opened.scene.manifest.step_ns / 1e9 : 0.1;
    if (opened.frame) this.ingest(opened.frame);
    this.simTime = this.frames[0]?.time ?? 0;
    this.startTime = this.simTime;
    this.status = "paused";
    this.onPageHide = () => { if (this.sessionId) this.fetchFn(`${CORE_API}/${this.sessionId}`, { method: "DELETE", keepalive: true }).catch(() => {}); };
    globalThis.addEventListener?.("pagehide", this.onPageHide);
  }

  // The replay's events before the moment carried on from: the list, the marks and the accident count go on from them.
  seed(events) {
    const from = this.startTime - 1e-6; // the session's first frame brings its own
    this.events.unshift(...events.filter(event => event.time < from).map(({ incident, incidentRepeat, ...event }) => event));
  }

  get duration() { return { start: this.startTime, end: Math.max(this.bufferEnd, this.simTime) }; }

  // Closes or reopens one lane at the next tick the core runs. Returns false with `message` set when the server refuses.
  async setLane(lane, closed) {
    if (!this.sessionId || this.status === "error") return false;
    try {
      await placeCall(`/${this.sessionId}/closures`, closed ? { close: lane } : { open: lane }, this.fetchFn);
    } catch (error) {
      this.message = error.message;
      return false;
    }
    if (this.status === "paused") { // a paused run shows the change at once: past the frames already computed ahead
      await this.inFlight;
      await this.request(1);
      if (this.status !== "error") this.simTime = this.bufferEnd;
    }
    return true;
  }

  reset() { return Promise.resolve(this); } // main.js goes back to the replay instead
  open() { return Promise.reject(new CoreError("bad_request", "接續的重播不能重新開始。")); }
}

async function placeCall(path, body, fetchFn = (...args) => globalThis.fetch(...args)) {
  const response = await fetchFn(`${PLACE_API}${path}`, body === undefined ? {} : { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) });
  const reply = await response.json().catch(() => null);
  if (!response.ok) throw new Error(reply?.error ?? `HTTP ${response.status}`);
  return reply;
}

// Asks the server to run `run` on to `tick`. `onProgress(done, target)` is called while it gets there; `signal` cancels.
export async function openPlaceLive({ run, tick, osm = null }, { onProgress, signal, label, pollMs = 500, fetchFn = (...args) => globalThis.fetch(...args) } = {}) {
  const { jobId } = await placeCall("/open", { run, tick }, fetchFn);
  for (;;) {
    if (signal?.aborted) {
      await placeCall(`/jobs/${jobId}/cancel`, {}, fetchFn).catch(() => {});
      return null;
    }
    const job = await placeCall(`/jobs/${jobId}`, undefined, fetchFn);
    if (job.status === "failed") throw new Error(job.error);
    if (job.status === "done") return new PlaceLiveSource(job.opened, { run, osm }, { label, fetchFn });
    onProgress?.(job.tick, job.target);
    await new Promise(resolve => setTimeout(resolve, pollMs));
  }
}
