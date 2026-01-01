// v0.5 Task 6: the long-distance episode. One ego drives a straight freeway of any length through a moving window of real cars in the C++ core;
// the traffic outside the window is a ghost stream (ghost.mjs) and a ghost becomes a real car only when it enters the window and the admission rule
// (window.mjs admit) lets it in. A car that leaves the window is retired (closed_loop.long_run, W-01). Frames are not kept: the metrics are streamed
// (stream-metrics.mjs) and the record carries the hash of the frame stream. The class wraps NativeEpisode (retain false, longRun true); it changes
// nothing about how a car moves in the core.
//
// The window is read at the start of a step (the ego's position in the last frame) and is constant during the step, so it trails the ego by at most
// one tick. The ghost stream is open loop and one way: ghosts never brake for a real car and nothing in the window reaches ghosts outside it.
import { readFileSync } from "node:fs";

import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { buildResult } from "../../studio/lab/result.mjs";
import { createHash } from "node:crypto";
import { EpisodeError } from "../episode.mjs";
import { NativeEpisode, nativeCliPath } from "../native-backend.mjs";
import { METRIC_VERSION } from "../metrics/v1.mjs";
import { buildScenario, ghostFieldFor, SUITE_VERSION, HEADWAY_S, TEMPLATES } from "../suite/long-freeway/index.mjs";
import { StepWatch } from "./step-watch.mjs";
import { StreamMetrics } from "./stream-metrics.mjs";
import { WindowPolicy, admit } from "./window.mjs";

// Rules register K-14 to K-19 (all [assumption]): the front band, the slow speed, the persistence and the invalid-record limits.
export const FRONT_BAND_M = 300;
export const FRONT_SLOW_MPS = 100 / 3.6 * 0.5; // 13.89 m/s
export const FRONT_PERSIST_TICKS = 100;
export const INVALID_FRONT_TICKS = 100;
export const INVALID_REAR_TICKS = 100;
export const DEFER_MAX_S = 5; // K-12
const HWM_EVERY_TICKS = 200;
// L4 (rules register K-64, K-24): live-heap checkpoints every 10 km of ego progress [assumption]; at 500 km the live heap and the core VmHWM are each at most 1.1 times the 100 km value (spec).
export const HEAP_CHECKPOINT_M = 10_000;
export const HEAP_RATIO_MAX = 1.1;

// W-12 (rules register K-70): the desired speed of an arrival. A ghost that enters at the FRONT edge is held at its ghost's current (merged) speed, which is what a lane of ghosts
// can do in the ghost world (a lane never passes its slowest member); every other entry keeps the class maximum. `item.speed_mps` is the ghost's speed at the entry. Limitation:
// a held car never speeds up after its platoon dissolves inside the window; it is far from the ego in the 1 km front zone.
export function entryDesiredMps(item, long) {
  const classMax = long.class_speeds_mps?.[item.type] ?? long.desired_mps;
  if (long.w12 && item.entered_from === "front" && Number.isFinite(item.speed_mps)) return Math.min(classMax, item.speed_mps);
  return classMax;
}

const isGhost = id => typeof id === "string" && id.startsWith("ghost-");
const sha256Hex = text => createHash("sha256").update(text).digest("hex");

function vmHwmMib(pid) {
  if (!pid) return null;
  try {
    const line = readFileSync(`/proc/${pid}/status`, "utf8").split("\n").find(row => row.startsWith("VmHWM:"));
    return line ? Number(line.split(/\s+/)[1]) / 1024 : null;
  } catch { return null; }
}

export class LongEpisode {
  #build; #native; #options; #field = null; #policy = null; #stream = null; #pending = []; #tick0 = 0; #started = 0; #startedAt = null; #wallS = null;
  #progress = 0; #hwmMib = null; #last = null; #endedAtWall = null;
  #c = null; #coreQueued = new Map(); #edgeOf = new Map(); #watch = null; #checkpoints = []; #nextCheckpoint = null; #heapEveryM = null;

  constructor({ scenarioId, seed, build, backend = "cpp", demand, rear_m, front_m, margin_m, distance_m, w10, w11, w11_merge, w12, full, heapCheckpointM = null, actionLevel = "L0", radiusM = 100, maxObjects = 64, cliPath, trace = false } = {}) {
    this.trace = trace ? [] : null;
    if (backend !== "cpp") throw new EpisodeError("unsupported", `the long-freeway scenarios run on the C++ backend only, not ${JSON.stringify(backend)}`);
    nativeCliPath({ backend: "cpp", cliPath });
    this.#build = build ?? buildScenario(scenarioId, seed, {
      ...(demand !== undefined && { demand }), ...(rear_m !== undefined && { rear_m }), ...(front_m !== undefined && { front_m }),
      ...(margin_m !== undefined && { margin_m }), ...(distance_m !== undefined && { distance_m }), ...(w10 !== undefined && { w10 }), ...(w11 !== undefined && { w11 }), ...(w11_merge !== undefined && { w11_merge }), ...(w12 !== undefined && { w12 }), ...(full !== undefined && { full }) });
    if (!this.#build.long) throw new EpisodeError("protocol", "a long episode needs a build from port/suite/long-freeway");
    this.#heapEveryM = heapCheckpointM;
    this.#options = { actionLevel, radiusM, maxObjects, cliPath };
    this.#native = new NativeEpisode({ build: this.#build, backend: "cpp", retain: false, longRun: true, actionLevel, radiusM, maxObjects, cliPath });
  }

  get tick() { return this.#native.tick; }
  get worldTick() { return this.#native.worldTick; }
  get ended() { return this.#native.ended; }
  get endReason() { return this.#native.endReason; }
  get pid() { return this.#native.pid; }
  get build() { return this.#build; }
  get latest() { return this.#native.latest; }
  frames() { return []; }
  close() { this.#native.close(); }

  reset() {
    const { long } = this.#build;
    this.#startedAt = Date.now();
    this.#started = process.hrtime.bigint();
    this.#endedAtWall = null; this.#wallS = null;
    this.#policy = new WindowPolicy({ rear_m: long.rear_m, front_m: long.front_m, margin_m: long.margin_m, road_end_m: long.road_m, dt_s: long.dt_s });
    this.#field = ghostFieldFor(this.#build);
    this.#stream = new StreamMetrics({ egoId: this.#build.ego.id, dt_s: long.dt_s });
    this.#watch = new StepWatch();
    this.#checkpoints = []; this.#nextCheckpoint = this.#heapEveryM;
    this.#pending = []; this.#coreQueued = new Map(); this.#edgeOf = new Map();
    this.#progress = 0;
    this.#hwmMib = null;
    const result = this.#native.reset();
    this.#tick0 = this.#native.worldTick;
    const frame = this.#native.latest;
    this.#last = frame;
    const initial = frame.observation.agents.filter(agent => agent.id !== this.#build.ego.id).length;
    this.#c = { materialized: initial, retired: 0, completed: 0, deferred_admissions: 0, deferred_ghosts: 0, deferred_ticks: 0, forced: 0,
      front_congested_ticks: 0, front_empty_ticks: 0, rear_blocked_ticks: 0, rear_queue_truncated: 0, sent: 0, front_run: 0, max_agents: initial,
      initial_window_cars: initial, edge_entries: { rear: 0, front: 0, inside: 0 }, forced_by_edge: { rear: 0, front: 0, inside: 0 }, peak_speed: {} };
    this.#stream.push(frame);
    this.#watch.push(frame.observation.agents);
    this.#sample();
    return result;
  }

  #sample() {
    const value = vmHwmMib(this.#native.pid);
    if (value !== null && (this.#hwmMib === null || value > this.#hwmMib)) this.#hwmMib = value;
  }

  step(action) {
    const egoId = this.#build.ego.id, { long } = this.#build, c = this.#c;
    if (!c) throw new EpisodeError("protocol", "step before reset");
    const t0 = this.#native.worldTick, t1 = t0 + 1;
    if (t0 % HWM_EVERY_TICKS === 0) this.#sample();
    const frame0 = this.#last;
    const agents = frame0.observation.agents;
    const ego = agents.find(agent => agent.id === egoId);
    let extra = null, bounds = null, retiredIds = [];
    if (ego) {
      bounds = this.#policy.bounds(ego.s_m);
      const retire = this.#policy.retire(agents, ego.s_m, egoId);
      retiredIds = retire.ids;
      c.rear_queue_truncated += retire.rear_queue_truncated;
      const fresh = this.#field.crossings(bounds, t0, t1).map(row => ({ ...row, deferred_ticks: 0 }));
      const candidates = [...this.#pending.map(item => this.#pinned(item, bounds)), ...fresh];
      const decision = admit(candidates, frame0, { headway_s: HEADWAY_S, defer_max_s: DEFER_MAX_S, dt_s: long.dt_s });
      const arrivals = [];
      const ghostSpeed = new Map(candidates.map(candidate => [candidate.id, candidate.speed_mps])); // a forced item's own speed is already lowered to its leader's
      for (const item of [...decision.admit, ...decision.forced]) {
        this.#edgeOf.set(item.id, item.entered_from);
        c.edge_entries[item.entered_from] = (c.edge_entries[item.entered_from] ?? 0) + 1;
        const forced = decision.forced.includes(item);
        if (forced) { c.forced += 1; c.forced_by_edge[item.entered_from] = (c.forced_by_edge[item.entered_from] ?? 0) + 1; }
        const desired = entryDesiredMps({ ...item, speed_mps: ghostSpeed.get(item.id) }, long);
        this.trace?.push({ tick: t1, id: item.id, lane_id: item.lane_id, forced, entered_from: item.entered_from, s_m: item.s_m, speed_mps: item.speed_mps, ghost_speed_mps: ghostSpeed.get(item.id), desired_mps: desired,
          gap_lead_m: item.gap_lead_m, gap_follow_m: item.gap_follow_m, follower_speed_mps: item.follower_speed_mps, leader_speed_mps: item.leader_speed_mps, deferred_ticks: item.deferred_ticks });
        // The core takes an entry front no smaller than the car's own length (native/core/world/world.cpp:3774, scenario.cpp:2586).
        const front = Math.max(item.s_m + item.length_m / 2, item.length_m);
        arrivals.push({ id: item.id, type: item.type, start_lane_id: item.lane_id, end_lane_id: item.lane_id, ...item.dims, entry_front_s_m: front,
          desired_mps: desired, entry_speed_mps: item.speed_mps });
      }
      this.#pending = decision.defer.map(item => {
        if (item.deferred_ticks === 0) c.deferred_ghosts += 1;
        c.deferred_ticks += 1;
        return { ...item, deferred_ticks: item.deferred_ticks + 1 };
      });
      if (this.#pending.some(item => item.entered_from === "rear")) c.rear_blocked_ticks += 1;
      c.sent += arrivals.length;
      if (arrivals.length || retiredIds.length) extra = { ...(arrivals.length && { arrivals }), ...(retiredIds.length && { retire: retiredIds }) };
    }
    const result = this.#native.step(action, { extra });
    c.retired += retiredIds.length;
    const frame = this.#native.latest;
    this.#last = frame;
    this.#progress += result.reward_terms?.progress_m ?? 0;
    // A ghost the core could not take at once waits in the core's own queue (it enters later at the place and speed it asked for): counted, and
    // while it waits it counts as pending at the edge it came from.
    for (const row of frame.boundary?.requested ?? []) {
      if (isGhost(row.id) && row.status === "queued") { c.deferred_admissions += 1; this.#coreQueued.set(row.id, this.#edgeOf.get(row.id) ?? "rear"); }
    }
    this.#edgeOf.clear();
    // The core lists a car that waited in its queue in no `entered` row, so a car is counted when its spawn event comes.
    for (const event of frame.events ?? []) if (event.type === "spawn" && isGhost(event.agent_id)) { c.materialized += 1; this.#coreQueued.delete(event.agent_id); }
    if ([...this.#coreQueued.values()].includes("rear") && !this.#pending.some(item => item.entered_from === "rear")) c.rear_blocked_ticks += 1;
    // A car that reaches the end of the road leaves as a despawn event (the core reports the exit row only for some of them): count each id once.
    const gone = new Set((frame.boundary?.exited ?? []).map(row => row.id));
    for (const event of frame.events ?? []) if (event.type === "despawn" && event.reason === "route_completed") gone.add(event.agent_id);
    for (const id of gone) if (isGhost(id)) c.completed += 1;
    c.max_agents = Math.max(c.max_agents, frame.observation.agents.length);
    for (const agent of frame.observation.agents) {
      if (agent.id === egoId) continue;
      const speed = Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]);
      if (!(speed <= (c.peak_speed[agent.type] ?? -1))) c.peak_speed[agent.type] = speed;
    }
    this.#stream.push(frame);
    this.#watch.push(frame.observation.agents);
    if (this.#nextCheckpoint !== null && this.#progress >= this.#nextCheckpoint) this.#checkpoint();
    if (bounds) this.#front(frame, bounds, egoId);
    if (this.#native.ended) { this.#sample(); this.#endedAtWall = process.hrtime.bigint(); }
    return result;
  }

  // L4 (rules register K-64): the live heap after a forced gc, the core's VmHWM and this process' RSS, each time the ego's progress passes a multiple of the
  // spacing. Without `node --expose-gc` the heap is sampled as it stands and the row says `gc: false` (the gate refuses such a row).
  #checkpoint() {
    const collected = typeof globalThis.gc === "function";
    if (collected) globalThis.gc();
    this.#sample();
    const memory = process.memoryUsage();
    this.#checkpoints.push({ at_m: this.#nextCheckpoint, distance_m: this.#progress, gc: collected, heap_used_mib: memory.heapUsed / 2 ** 20, heap_total_mib: memory.heapTotal / 2 ** 20,
      node_rss_mib: memory.rss / 2 ** 20, core_hwm_mib: this.#hwmMib, core_rss_mib: this.#coreRssMib() });
    while (this.#nextCheckpoint <= this.#progress) this.#nextCheckpoint += this.#heapEveryM;
  }

  #coreRssMib() {
    try {
      const line = readFileSync(`/proc/${this.#native.pid}/status`, "utf8").split("\n").find(row => row.startsWith("VmRSS:"));
      return line ? Number(line.split(/\s+/)[1]) / 1024 : null;
    } catch { return null; }
  }

  // A deferred ghost waits on the edge it came from: it moves with the window, not along its own trajectory (the plan's pinned entry).
  #pinned(item, bounds) {
    const half = item.length_m / 2;
    const edge = item.entered_from === "rear" ? bounds.rear : item.entered_from === "front" ? bounds.front : item.s_m;
    return { ...item, s_m: Math.min(Math.max(edge, half), this.#build.long.road_m - half) };
  }

  // The front band (front - 300 m to front, relative to the ego at t0): the mean speed of every other car in it, 10 s in a row below 13.89 m/s.
  #front(frame, bounds, egoId) {
    const c = this.#c;
    let count = 0, sum = 0;
    for (const agent of frame.observation.agents) {
      if (agent.id === egoId || !(agent.s_m >= bounds.front - FRONT_BAND_M && agent.s_m <= bounds.front)) continue;
      count += 1;
      sum += Math.hypot(agent.velocity_mps[0], agent.velocity_mps[1]);
    }
    if (count === 0) { c.front_empty_ticks += 1; c.front_run = 0; return; }
    c.front_run = sum / count < FRONT_SLOW_MPS ? c.front_run + 1 : 0;
    if (c.front_run >= FRONT_PERSIST_TICKS) c.front_congested_ticks += 1;
  }

  // The `long` block of the record (also readable during the run).
  longBlock() {
    const c = this.#c ?? {};
    const frame = this.#last;
    const active = frame ? frame.observation.agents.filter(agent => isGhost(agent.id)).length : 0;
    const pendingCore = frame ? Object.values(frame.observation.pending ?? {}).reduce((sum, value) => sum + value, 0) : 0;
    const wallS = this.#wallSeconds();
    const simS = this.#native.tick * this.#build.long.dt_s;
    const nodeMib = process.resourceUsage().maxRSS / 1024;
    const rss = this.#hwmMib === null ? null : nodeMib + this.#hwmMib;
    const unsafe = { deferred_ghosts: c.deferred_ghosts ?? 0, deferred_ticks: c.deferred_ticks ?? 0, forced: c.forced ?? 0 };
    const conserved = c.materialized === c.retired + active + c.completed;
    const valid = (c.front_congested_ticks ?? 0) < INVALID_FRONT_TICKS && (c.rear_blocked_ticks ?? 0) < INVALID_REAR_TICKS && unsafe.forced < 1;
    return { distance_m: this.#progress, route_distance_m: this.#build.long.distance_m, sim_time_s: simS, wall_s: wallS,
      realtime_factor: wallS > 0 ? simS / wallS : null, rss_peak_mib: rss, node_rss_peak_mib: nodeMib, core_rss_peak_mib: this.#hwmMib,
      materialized: c.materialized ?? 0, retired: c.retired ?? 0, completed: c.completed ?? 0, active_at_end: active, core_pending: pendingCore,
      sent: c.sent ?? 0, deferred_admissions: c.deferred_admissions ?? 0, entry_unsafe_gap: unsafe,
      front_congested_ticks: c.front_congested_ticks ?? 0, front_empty_ticks: c.front_empty_ticks ?? 0, rear_blocked_ticks: c.rear_blocked_ticks ?? 0,
      rear_queue_truncated: c.rear_queue_truncated ?? 0, edge_entries: { ...(c.edge_entries ?? { rear: 0, front: 0, inside: 0 }) }, forced_by_edge: { ...(c.forced_by_edge ?? { rear: 0, front: 0, inside: 0 }) }, peak_speed_mps_by_type: { ...(c.peak_speed ?? {}) },
      prefill: { ...this.#build.long.prefill, window_cars: c.initial_window_cars ?? 0 },
      steps: this.#watch ? this.#watch.result() : null, checkpoints: this.#checkpoints.map(row => ({ ...row })),
      conserved, valid, max_agents: c.max_agents ?? 0, window: { rear_m: this.#build.long.rear_m, front_m: this.#build.long.front_m, margin_m: this.#build.long.margin_m },
      demand: this.#build.long.demand, stream_sha256: this.#native.record().frames_sha256 };
  }

  #wallSeconds() {
    const end = this.#endedAtWall ?? process.hrtime.bigint();
    return Number(end - this.#started) / 1e9;
  }

  // The result record: junction-result-v1 plus `benchmark` and `long`, and the hash fields the protocol server reads (actions is empty: no replay is kept).
  record({ planner = null, split = null, splitsSha256 = null, engine = null, command = null } = {}) {
    const hashes = this.#native.record();
    const long = this.longBlock();
    const build = this.#build;
    const failed = this.endReason === "engine_error";
    const progress = this.#progress;
    const routeM = build.long.distance_m;
    const stream = this.#stream.result({ endReason: this.endReason, progressM: progress, routeLengthM: routeM, travelTimeS: this.#native.tick * build.long.dt_s });
    const template = TEMPLATES.get(build.scenarioId);
    const record = buildResult({
      experimentId: `junction-bench-long/${split ?? "dev"}/${planner?.name ?? "unknown"}`, runId: `${planner?.name ?? "run"}/${build.scenarioId}/${build.subSeeds.master}`,
      target: { kind: "core", entry: "port/long/long-episode.mjs", scenario: build.scenarioId },
      parameters: { scenario_id: build.scenarioId, seed: build.subSeeds.master, split, planner: planner?.name ?? null, action_level: "L0", backend: "cpp",
        demand: long.demand, ...long.window },
      seed: build.subSeeds.master, status: failed ? "failed" : "done", error: failed ? (this.endReason ?? null) : null, warnings: [],
      startedAt: this.#startedAt ?? Date.now(), endedAt: Date.now(),
      provenance: { ...(engine ?? {}), ...(command && { command }) },
      metrics: stream.panel.filter(metric => Number.isFinite(metric.value)).map(({ name, value, unit }) => ({ name, value, unit, source: `port/long/stream-metrics.mjs ${METRIC_VERSION}` })),
      outputs: [], validity: { level: "unvalidated", basis: null },
    });
    record.benchmark = {
      suite_version: SUITE_VERSION, split, scenario_id: build.scenarioId, seed: build.subSeeds.master, action_level: "L0", protocol_version: "1.0", backend: "cpp",
      planner, metric_version: METRIC_VERSION, metrics: stream.panel, progress_m: stream.progress_m, travel_time_s: stream.travel_time_s,
      mean_speed_mps: stream.mean_speed_mps,
      hashes: { scenario_sha256: hashes.scenario_sha256, actions_sha256: hashes.actions_sha256, frames_sha256: hashes.frames_sha256 }, splits_sha256: splitsSha256,
      end_reason: this.endReason, episode_ticks: this.tick, world_tick: this.worldTick,
      template_provenance_sha256: template ? sha256Hex(canonicalJson(template.provenance)) : null, valid: long.valid, record_error: null,
    };
    record.long = long;
    return Object.assign(record, { actions: [], frames_sha256: hashes.frames_sha256, actions_sha256: hashes.actions_sha256, scenario_sha256: hashes.scenario_sha256 });
  }
}
