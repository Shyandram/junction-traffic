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

// v0.8 T8 (rules register K-480, V8-09): the non-mesoscopic comparison arm. `ghostFix` is absent in every v0.5 run; absent means the v0.5 behaviour, bit for bit.
// Two independent switches, each a fix for one traced mechanism (docs/superpowers/research/2026-12-11-v08-coupling-design.md):
//   opening_cap     the real cars of the opening window get desired_mps = min(desired_mps, entry_speed_mps), the speed their ghost has in the ghost lane at the start (W-12 for the opening cars);
//   front_lookahead a ghost becomes a real car inside [rear, front + margin_m] instead of [rear, front]: the zone real cars live in is the zone ghosts are real in.
// g2 (rules register K-487, rule round 1) is g1 plus: a deferred front candidate keeps its distance behind the front it was first offered at, instead of being pinned on the front itself.
// g3 (rules register K-494, rule round 2, the last) is g2 plus two more switches, each a fix for one traced mechanism (docs/superpowers/research/2026-12-11-v08-coupling-design.md section 9):
//   ahead_cap       an opening car and a front entry take desired_mps = min(desired_mps, the merged speed of the ghost directly ahead of it in its ghost lane) at the moment it enters;
//   own_trajectory  a deferred front candidate is placed at its own ghost's position and speed of every tick (g2: kept offset behind the front); one that has left the zone real cars
//                   live in (past front + margin_m, or past the road end) is dropped, not forced in.
// The two g3 keys are refused for g1 and g2, so those two arms cannot change.
export const GHOST_FIX_VERSIONS = Object.freeze(["g1", "g2", "g3"]);
export function checkGhostFix(option) {
  if (option === undefined || option === null) return null;
  if (typeof option !== "object" || Array.isArray(option)) throw new EpisodeError("protocol", "ghostFix must be an object");
  const allowed = new Set(["version", "opening_cap", "front_lookahead", ...(option.version === "g3" ? ["ahead_cap", "own_trajectory"] : [])]);
  for (const key of Object.keys(option)) if (!allowed.has(key)) throw new EpisodeError("protocol", `ghostFix has an unknown key: ${key}`);
  if (!GHOST_FIX_VERSIONS.includes(option.version)) throw new EpisodeError("protocol", `ghostFix.version must be one of ${GHOST_FIX_VERSIONS.join(", ")}`);
  for (const key of ["opening_cap", "front_lookahead", "ahead_cap", "own_trajectory"]) {
    if (option[key] !== undefined && typeof option[key] !== "boolean") throw new EpisodeError("protocol", `ghostFix.${key} must be a boolean`);
  }
  const base = { version: option.version, opening_cap: option.opening_cap === true, front_lookahead: option.front_lookahead === true };
  return Object.freeze(option.version === "g3" ? { ...base, ahead_cap: option.ahead_cap === true, own_trajectory: option.own_trajectory === true } : base);
}

// opening_cap (K-480): a copy of the build whose opening-window cars (the prefill arrivals of the schedule, the ego excluded) have desired_mps = min(desired_mps, entry_speed_mps).
// ahead_cap (K-494, g3): the same cars also take the merged speed of the ghost directly ahead of them in their lane at the entry tick (`aheadSpeed(id)`, null: no cap); `ahead_capped` counts
// the cars that this lowered below what the other rule left them at. The scenario hash is derived from the original build's and the option, so the two arms never share a scenario_sha256.
export function capOpeningCars(build, option, aheadSpeed = null) {
  const egoId = build.ego.id;
  let capped = 0, aheadCapped = 0;
  const schedule = new Map();
  for (const [tick, input] of build.schedule) {
    if (!input.arrivals?.length) { schedule.set(tick, input); continue; }
    const arrivals = input.arrivals.map(arrival => {
      if (arrival.id === egoId) return arrival;
      let desired = arrival.desired_mps;
      if (option.opening_cap && Number.isFinite(arrival.entry_speed_mps) && arrival.entry_speed_mps < desired) { desired = arrival.entry_speed_mps; capped += 1; }
      const ahead = option.ahead_cap && aheadSpeed ? aheadSpeed(arrival.id) : null;
      let aheaded = false;
      if (Number.isFinite(ahead) && ahead < desired) { desired = ahead; aheadCapped += 1; aheaded = true; }
      if (desired === arrival.desired_mps) return arrival;
      // The core refuses an entry speed above the desired speed (world.cpp:3797), so a car that is lowered by the ghost ahead enters at that speed too (K-495).
      return { ...arrival, desired_mps: desired, ...(aheaded && Number.isFinite(arrival.entry_speed_mps) && { entry_speed_mps: Math.min(arrival.entry_speed_mps, desired) }) };
    });
    schedule.set(tick, { ...input, arrivals });
  }
  const scenarioSha256 = createHash("sha256").update(canonicalJson({ base: build.scenarioSha256, ghost_fix: option })).digest("hex");
  return { build: { ...build, schedule, scenarioSha256 }, capped, aheadCapped };
}

// own_trajectory (K-494, g3): where a deferred front candidate is at tick `tick`. null: the rule does not apply (not a g3 own_trajectory candidate, or no ghost place for it).
// { drop: true }: its ghost has left the zone real cars live in (past `frontLimitM`, the retire line front + margin_m) or its body is past the road end `roadM`: it is not a real car.
// Otherwise { item }: the candidate at its own ghost's place and merged speed of this tick. `field` is the ghost field (positionOf takes nothing from it).
export function placeOwnTrajectory({ item, field, tick, frontLimitM, roadM }) {
  if (item.entered_from !== "front" || item.merge_index === undefined) return null;
  const own = field.positionOf(item.lane_id, item.merge_index, tick);
  if (!own) return null;
  if (own.s_m > frontLimitM || own.s_m + item.length_m / 2 > roadM) return { drop: true };
  return { item: { ...item, s_m: own.s_m, speed_mps: own.speed_mps } };
}

// ahead_cap (K-494, g3) for a front entry: the desired speed after the cap, and whether the cap lowered it. Rear and inside entries, and a ghost with none ahead, are not capped.
export function aheadCapDesired({ item, desired, field, tick }) {
  if (item.entered_from !== "front" || item.merge_index === undefined) return { desired, ahead_mps: null, capped: false };
  const ahead = field.aheadSpeedOf(item.lane_id, item.merge_index, tick);
  if (Number.isFinite(ahead) && ahead < desired) return { desired: ahead, ahead_mps: ahead, capped: true };
  return { desired, ahead_mps: Number.isFinite(ahead) ? ahead : null, capped: false };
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
  #fix = null; #fixCounts = null; #openingAheadCapped = 0; #gapToleranceM;

  constructor({ scenarioId, seed, build, backend = "cpp", demand, rear_m, front_m, margin_m, distance_m, w10, w11, w11_merge, w12, full, heapCheckpointM = null, actionLevel = "L0", radiusM = 100, maxObjects = 64, cliPath, trace = false, ghostFix, gap_tolerance_m } = {}) {
    this.trace = trace ? [] : null;
    this.#fix = checkGhostFix(ghostFix);
    // flow-7: the floating-point slack of the admission gap tests (window.mjs admit). Absent: the exact comparison, and nothing new in the record.
    if (gap_tolerance_m !== undefined && !(Number.isFinite(gap_tolerance_m) && gap_tolerance_m >= 0)) throw new EpisodeError("protocol", "gap_tolerance_m must be a finite number >= 0");
    this.#gapToleranceM = gap_tolerance_m;
    this.#fixCounts = this.#fix ? { opening_capped_cars: 0, lookahead_entries: 0, ...(this.#fix.version === "g3" && { ahead_capped_cars: 0, own_dropped: 0 }) } : null;
    if (backend !== "cpp") throw new EpisodeError("unsupported", `the long-freeway scenarios run on the C++ backend only, not ${JSON.stringify(backend)}`);
    nativeCliPath({ backend: "cpp", cliPath });
    this.#build = build ?? buildScenario(scenarioId, seed, {
      ...(demand !== undefined && { demand }), ...(rear_m !== undefined && { rear_m }), ...(front_m !== undefined && { front_m }),
      ...(margin_m !== undefined && { margin_m }), ...(distance_m !== undefined && { distance_m }), ...(w10 !== undefined && { w10 }), ...(w11 !== undefined && { w11 }), ...(w11_merge !== undefined && { w11_merge }), ...(w12 !== undefined && { w12 }), ...(full !== undefined && { full }) });
    if (!this.#build.long) throw new EpisodeError("protocol", "a long episode needs a build from port/suite/long-freeway");
    if (this.#fix?.opening_cap || this.#fix?.ahead_cap) {
      // ahead_cap (g3): the speed of the ghost ahead of an opening car, read at the entry tick from a second, untouched ghost field (peek takes no ghost).
      let aheadSpeed = null;
      if (this.#fix.ahead_cap) {
        const twin = ghostFieldFor(this.#build), at = this.#build.long.entry_tick;
        const rows = new Map(twin.peek({ rear: -1, front: this.#build.long.road_m }, at).map(row => [row.id, row]));
        aheadSpeed = id => { const row = rows.get(id); return row ? twin.aheadSpeedOf(row.lane_id, row.merge_index, at) : null; };
      }
      const capped = capOpeningCars(this.#build, this.#fix, aheadSpeed);
      this.#build = capped.build;
      this.#fixCounts.opening_capped_cars = capped.capped;
      if (this.#fix.ahead_cap) this.#openingAheadCapped = capped.aheadCapped;
    }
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
    if (this.#fixCounts) { this.#fixCounts.lookahead_entries = 0; if (this.#fix.version === "g3") { this.#fixCounts.ahead_capped_cars = this.#openingAheadCapped; this.#fixCounts.own_dropped = 0; } }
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
      // front_lookahead (K-480): ghosts are taken into the world up to `front + margin_m`, the zone real cars can be in; absent, `gate` is `bounds` itself.
      const gate = this.#fix?.front_lookahead ? { rear: bounds.rear, front: bounds.front + long.margin_m } : bounds;
      const keepOffset = gate !== bounds && this.#fix.version !== "g1"; // K-487 (g2, and g3 for the candidates own_trajectory does not place)
      const fresh = this.#field.crossings(gate, t0, t1).map(row => ({ ...row, deferred_ticks: 0, ...(keepOffset && { pin_offset_m: Math.max(0, gate.front - row.s_m) }) }));
      const waiting = [];
      for (const item of this.#pending) {
        // own_trajectory (K-494): a deferred front candidate that has left the zone real cars live in (the retire line, front + margin_m, or the road end) is not a real car: it is dropped, not forced in.
        const own = this.#fix?.own_trajectory ? placeOwnTrajectory({ item, field: this.#field, tick: t1, frontLimitM: bounds.front + long.margin_m, roadM: long.road_m }) : null;
        if (own?.drop) { this.#fixCounts.own_dropped += 1; continue; }
        waiting.push(own ? own.item : this.#pinned(item, gate));
      }
      const candidates = [...waiting, ...fresh];
      const decision = admit(candidates, frame0, { headway_s: HEADWAY_S, defer_max_s: DEFER_MAX_S, dt_s: long.dt_s, gap_tolerance_m: this.#gapToleranceM });
      const arrivals = [];
      const ghostSpeed = new Map(candidates.map(candidate => [candidate.id, candidate.speed_mps])); // a forced item's own speed is already lowered to its leader's
      for (const item of [...decision.admit, ...decision.forced]) {
        this.#edgeOf.set(item.id, item.entered_from);
        c.edge_entries[item.entered_from] = (c.edge_entries[item.entered_from] ?? 0) + 1;
        if (gate !== bounds && item.s_m > bounds.front) this.#fixCounts.lookahead_entries += 1;
        const forced = decision.forced.includes(item);
        if (forced) { c.forced += 1; c.forced_by_edge[item.entered_from] = (c.forced_by_edge[item.entered_from] ?? 0) + 1; }
        let desired = entryDesiredMps({ ...item, speed_mps: ghostSpeed.get(item.id) }, long);
        // ahead_cap (K-494): a front entry runs no faster than the ghost directly ahead of it in its ghost lane does now.
        let aheadMps = null, aheadCapped = false;
        if (this.#fix?.ahead_cap) {
          const capped = aheadCapDesired({ item, desired, field: this.#field, tick: t1 });
          desired = capped.desired; aheadMps = capped.ahead_mps;
          if (capped.capped) { this.#fixCounts.ahead_capped_cars += 1; aheadCapped = true; }
        }
        this.trace?.push({ tick: t1, id: item.id, lane_id: item.lane_id, forced, entered_from: item.entered_from, s_m: item.s_m, speed_mps: item.speed_mps, ghost_speed_mps: ghostSpeed.get(item.id), desired_mps: desired,
          gap_lead_m: item.gap_lead_m, gap_follow_m: item.gap_follow_m, follower_speed_mps: item.follower_speed_mps, leader_speed_mps: item.leader_speed_mps, deferred_ticks: item.deferred_ticks,
          ...(aheadMps !== null && { ahead_speed_mps: aheadMps }) });
        // The core takes an entry front no smaller than the car's own length (native/core/world/world.cpp:3774, scenario.cpp:2586).
        const front = Math.max(item.s_m + item.length_m / 2, item.length_m);
        arrivals.push({ id: item.id, type: item.type, start_lane_id: item.lane_id, end_lane_id: item.lane_id, ...item.dims, entry_front_s_m: front,
          desired_mps: desired, entry_speed_mps: aheadCapped ? Math.min(item.speed_mps, desired) : item.speed_mps }); // K-495: the core refuses an entry speed above the desired speed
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
    const edge = item.entered_from === "rear" ? bounds.rear : item.entered_from === "front" ? bounds.front - (item.pin_offset_m ?? 0) : item.s_m;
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
      demand: this.#build.long.demand,
      ...(this.#fix && { ghost_fix: { version: this.#fix.version, opening_cap: this.#fix.opening_cap, front_lookahead: this.#fix.front_lookahead,
        ...(this.#fix.version === "g3" && { ahead_cap: this.#fix.ahead_cap, own_trajectory: this.#fix.own_trajectory }), ...this.#fixCounts } }),
      ...(this.#gapToleranceM !== undefined && { gap_tolerance_m: this.#gapToleranceM }),
      stream_sha256: this.#native.record().frames_sha256 };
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
