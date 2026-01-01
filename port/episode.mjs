// junction-av-v1 L0 episode (spec §5.2-5.8, docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md). One synchronous
// CorridorWorld driven tick by tick: the scheduled boundary input of the build (demand, script and the ego arrival, which the
// schedule already holds) plus, for the ego, the L0 proposal {max_speed_mps?, lane_change_zone_id?} given to
// stepWithTrafficPolicy. Every frame and every boundary input with its proposals is recorded, so replay needs no RNG.
import { createHash } from "node:crypto";

import { InvalidBoundaryAction } from "../research/corridor-boundary.mjs";
import { CorridorWorld } from "../research/corridor-world.mjs";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { NativeEpisode, nativeCliPath } from "./native-backend.mjs";
import { buildMap, buildObservation } from "./observation.mjs";
import { buildScenario } from "./suite/index.mjs";
import { createEgoTracker } from "./suite/run.mjs";

// Plan Global Constraints: protocol, version_mismatch and engine_error are fatal. episode_ended (ruling P5) is not.
const FATAL_CODES = new Set(["protocol", "version_mismatch", "engine_error"]);
export class EpisodeError extends Error {
  constructor(code, message, { fatal = FATAL_CODES.has(code), cause } = {}) {
    super(message, cause === undefined ? undefined : { cause });
    this.name = "EpisodeError";
    this.code = code;
    this.fatal = fatal;
  }
}

// Fix round 1 ruling (Tasks 7+8), assumed: the follower-delay run-out stops at twice the scenario duration even if traffic
// has not cleared; vehicles still in then are reported as censored (port/metrics/l0.mjs).
export const RUN_OUT_CAP_FACTOR = 2;

// The signal plan continued to `capTicks` for the run-out: a fixed-cycle plan (it repeats with `cycle` from tick 0, which the
// suite test checks per template) keeps cycling; a one-shot timeline holds each group's last state (assumed). Without this the
// core reports the state as unknown once the plan ends, and vehicles wait at the stop line forever.
export function extendSignalPlan(intervals, cycle, capTicks) {
  const out = intervals.map(item => ({ ...item }));
  for (const group of [...new Set(intervals.map(item => item.signal_group_id))]) {
    const rows = intervals.filter(item => item.signal_group_id === group);
    const end = Math.max(...rows.map(item => item.until_tick));
    // The source plans run one tick past the duration (until_tick = duration + 1); the extension does the same at the cap.
    const until = capTicks + 1;
    if (end >= until) continue;
    const last = rows.find(item => item.until_tick === end);
    // New intervals start at the plan's end and never lengthen an existing one, so until_tick in the observed signals (and
    // anything the core derives from it) is unchanged up to the end of the original plan.
    if (cycle === null || end < cycle) {
      out.push({ ...last, tick: end, until_tick: until });
      continue;
    }
    const at = tick => rows.find(item => item.tick <= tick && tick < item.until_tick);
    let current = null;
    for (let tick = end; tick < until; tick++) {
      const { state, source } = at(tick % cycle);
      if (current && current.state === state && current.source === source) current.until_tick = tick + 1;
      else out.push(current = { ...last, tick, until_tick: tick + 1, state, source });
    }
  }
  return out;
}

// Plan Task 4, plan call, assumed: below 1 m of progress over limits.egoBlockedS (180 s, spec §5.7 after the CARLA Leaderboard)
// the ego counts as blocked.
export const EGO_BLOCKED_MIN_PROGRESS_M = 1;
const ACTION_KEYS = new Set(["max_speed_mps", "lane_change_zone_id"]);
const PEEK = Symbol("policy-row peek");

const lineHash = () => createHash("sha256");
const hashLine = (hash, row) => hash.update(`${canonicalJson(row)}\n`);
const involves = (event, id) => Object.values(event).some(value => value === id);

export class Episode {
  #build; #egoId; #radiusM; #maxObjects; #blockedTicks; #dt;
  #world = null; #worldTick = 0; #tickBase = 0; #frames = []; #lines = []; #framesHash = null; #actionsHash = null;
  #tracker = null; #policyInput = null; #egoRow = null; #progress = 0; #progressByTick = null;
  #ended = false; #endReason = null;

  constructor(options = {}) {
    // backend: "cpp" or the environment variable JUNCTION_CORE_CLI hands the episode to the C++ core (port/native-backend.mjs);
    // backend: "js" keeps the JS world. The JS path is the default.
    if (nativeCliPath(options) !== null) return new NativeEpisode(options);
    const { scenarioId, seed, build, actionLevel = "L0", radiusM = 100, maxObjects = 64 } = options ?? {};
    if (actionLevel !== "L0") throw new EpisodeError("protocol", `Unsupported action level ${actionLevel}; P1 serves L0 only`);
    // Spec §5.3: radius_m 100 m (nuPlan IDM agents' simulation radius), max_objects 64 (plan Global Constraints).
    if (!(Number.isFinite(radiusM) && radiusM > 0) || !(Number.isSafeInteger(maxObjects) && maxObjects >= 0)) {
      throw new EpisodeError("protocol", `Invalid observation options radius_m ${radiusM}, max_objects ${maxObjects}`);
    }
    // Ruling P3: a pre-built scenario object may stand in for { scenarioId, seed } (tests use synthetic builds).
    this.#build = build ?? buildScenario(scenarioId, seed);
    this.#egoId = this.#build.ego.id;
    this.#radiusM = radiusM;
    this.#maxObjects = maxObjects;
    const stepNs = this.#build.scenario.manifest.step_ns;
    this.#dt = stepNs / 1e9;
    this.#blockedTicks = Math.round(this.#build.limits.egoBlockedS * 1e9 / stepNs);
  }

  // Spec §5.2: the episode tick counts from 0 at the reset reply; each step returns the current tick + 1. The world tick
  // (the core's target_tick, which record() and replay keep) is reported beside it.
  get tick() { return this.#worldTick - this.#tickBase; }
  get worldTick() { return this.#worldTick; }
  get ended() { return this.#ended; }
  get endReason() { return this.#endReason; }

  // Ruling P6: the recorded core frames, one per tick from tick 1, for replay and audit.
  frames() { return [...this.#frames]; }

  record() {
    if (!this.#world) throw new EpisodeError("protocol", "record before reset");
    return { actions: structuredClone(this.#lines), frames_sha256: this.#framesHash.copy().digest("hex"),
      actions_sha256: this.#actionsHash.copy().digest("hex"), scenario_sha256: this.#build.scenarioSha256 };
  }

  // Reruns the recorded boundary inputs with a policy that returns the recorded proposals; returns frames_sha256. The recorded
  // scenario_sha256 is required, and a rebuilt scenario with another hash (another seed, suite or code) throws
  // scenario_mismatch instead of replaying silently to other frames (final review fix 6).
  static replay(scenarioId, seed, actions, { build, scenarioSha256 } = {}) {
    if (typeof scenarioSha256 !== "string" || !/^[0-9a-f]{64}$/.test(scenarioSha256)) {
      throw new EpisodeError("protocol", "replay needs the recorded scenario_sha256 (64 hex characters)");
    }
    const rebuilt = build ?? buildScenario(scenarioId, seed);
    if (rebuilt.scenarioSha256 !== scenarioSha256) {
      throw new EpisodeError("scenario_mismatch", `rebuilt ${scenarioId} seed ${seed} has scenario_sha256 ${rebuilt.scenarioSha256}, ` +
        `not the recorded ${scenarioSha256}`);
    }
    const { scenario } = rebuilt;
    const world = new CorridorWorld();
    world.reset(structuredClone(scenario));
    const hash = lineHash();
    for (const { input, proposals } of actions) {
      hashLine(hash, world.stepWithTrafficPolicy(structuredClone(input), () => structuredClone(proposals)).frame);
    }
    return hash.digest("hex");
  }

  // Task 7 ruling, extended in fix round 1: the recorded episode replayed and then continued with the scheduled boundary input
  // and no proposal (the ego, if still in, goes back to the rule layer; assumed). Past the scenario duration it continues with
  // empty inputs until every non-ego vehicle requested by the duration has exited, up to RUN_OUT_CAP_FACTOR x the duration.
  // The run-out world is the scenario with manifest.duration_ticks set to that cap and its signal plan extended over it
  // (extendSignalPlan); its frames equal the episode's except for `done` / `end_reason` on the duration tick. These frames are
  // a metric input only (follower delay); they never enter an episode's frames(), record() or hashes.
  static runOut(build, actions) {
    const durationTicks = build.limits.durationTicks;
    const capTicks = RUN_OUT_CAP_FACTOR * durationTicks;
    const scenario = structuredClone(build.scenario);
    scenario.manifest.duration_ticks = capTicks;
    if (scenario.signalIntervals?.length) {
      scenario.signalIntervals = extendSignalPlan(scenario.signalIntervals, build.signalCycleTicks ?? null, capTicks);
    }
    const waiting = new Set();
    for (const [tick, input] of build.schedule) {
      if (tick > durationTicks) continue;
      for (const arrival of input.arrivals ?? []) if (arrival.id !== build.ego.id && arrival.type !== "pedestrian") waiting.add(arrival.id);
    }
    const world = new CorridorWorld();
    world.reset(scenario);
    const frames = [];
    const step = (input, proposals) => {
      const { frame } = world.stepWithTrafficPolicy(structuredClone(input), () => structuredClone(proposals));
      for (const row of frame.boundary?.exited ?? []) waiting.delete(row.id);
      frames.push(frame);
    };
    for (const { input, proposals } of actions) step(input, proposals);
    for (let tick = actions.length + 1; tick <= capTicks; tick++) {
      if (tick > durationTicks && waiting.size === 0) break;
      step(tick <= durationTicks ? build.schedule.get(tick) ?? { target_tick: tick } : { target_tick: tick }, []);
    }
    return frames;
  }

  reset() {
    const { scenario, ego, limits } = this.#build;
    this.#world = new CorridorWorld();
    this.#world.reset(structuredClone(scenario));
    this.#worldTick = 0;
    this.#tickBase = 0;
    this.#frames = [];
    this.#lines = [];
    this.#framesHash = lineHash();
    this.#actionsHash = lineHash();
    this.#tracker = createEgoTracker(this.#build, this.#egoId);
    this.#policyInput = null;
    this.#egoRow = null;
    this.#progress = 0;
    this.#progressByTick = new Float64Array(this.#blockedTicks + 1);
    this.#ended = false;
    this.#endReason = null;
    // Spec §5.6 item 1: with no room at the entrance, reset keeps stepping (rule-controlled, recorded) until the ego enters,
    // up to limits.entryCapTicks past its entry tick and never past the scenario duration.
    const deadline = Math.min(ego.entryTick + limits.entryCapTicks, limits.durationTicks);
    try {
      while (this.#tracker.spawnTick === null) {
        if (this.#worldTick >= deadline) {
          this.#end("engine_error");
          throw new EpisodeError("engine_error", `ego did not enter within ${deadline - ego.entryTick} ticks of its entry ` +
            `tick ${ego.entryTick} (stopped at world tick ${this.#worldTick}; ${this.#tracker.summary(this.#worldTick).reason})`);
        }
        // With no proposal, a core rejection here is already a fatal engine_error (#advance).
        this.#advance(null);
      }
      this.#peek();
    } catch (error) {
      // A failed reset never starts the episode: its episode tick stays 0 while worldTick says where the wait stopped.
      this.#tickBase = this.#worldTick;
      throw error;
    }
    this.#trackProgress(null);
    if (this.#worldTick >= limits.durationTicks) this.#end("time_limit");
    this.#tickBase = this.#worldTick;
    return { tick: 0, time_ns: 0, world_tick: this.#worldTick, obs: this.#observe(), map: buildMap(scenario.map),
      scenarioSha256: this.#build.scenarioSha256 };
  }

  step(action) {
    if (!this.#world) throw new EpisodeError("protocol", "step before reset");
    if (this.#ended) throw new EpisodeError("episode_ended", "episode ended", { fatal: false });
    const proposal = this.#proposal(action);
    const previous = this.#egoRow;
    const { frame, rejected } = this.#advance(proposal);
    const exited = frame.boundary.exited.some(row => row.id === this.#egoId);
    // Once the ego has left there is no ego row to read and the episode ends; the stale row must not reach the observation.
    if (exited) this.#policyInput = this.#egoRow = null;
    else this.#peek();
    const progress = this.#trackProgress(previous, frame, exited);
    const ego = frame.applied_actions[this.#egoId];
    let endReason = null, endDetail = null;
    if (exited) endReason = "goal_reached";
    else if (this.#blocked()) {
      endReason = "ego_blocked";
      endDetail = `ego_blocked: under ${EGO_BLOCKED_MIN_PROGRESS_M} m of route progress over the last ` +
        `${this.#build.limits.egoBlockedS} s; ${this.#tracker.summary(this.#worldTick).reason}`;
    } else if (this.#worldTick >= this.#build.limits.durationTicks) {
      endReason = "time_limit";
      endDetail = this.#tracker.summary(this.#worldTick).reason;
    }
    if (endReason) this.#end(endReason);
    return {
      tick: this.tick, world_tick: this.#worldTick, obs: this.#observe(),
      applied: { requested_speed_cap_mps: ego?.requested_speed_cap_mps ?? null,
        lane_change_request: structuredClone(ego?.lane_change_request ?? null) },
      rejected, events: frame.events.filter(event => involves(event, this.#egoId)),
      reward_terms: { progress_m: progress },
      terminated: endReason === "goal_reached", truncated: endReason === "ego_blocked" || endReason === "time_limit",
      end_reason: endReason, end_detail: endDetail,
    };
  }

  // L0 action -> the ego's traffic-policy proposal, validated before the world is touched. null or {} hands the ego back to
  // the rule layer (spec §5.4).
  #proposal(action) {
    if (action === null || action === undefined) return null;
    const invalid = message => new EpisodeError("invalid_action", message);
    if (typeof action !== "object" || Array.isArray(action)) throw invalid("An L0 action is an object or null");
    for (const key of Object.keys(action)) if (!ACTION_KEYS.has(key)) throw invalid(`Unknown L0 action field ${key}`);
    const hasSpeed = Object.hasOwn(action, "max_speed_mps"), hasZone = Object.hasOwn(action, "lane_change_zone_id");
    if (!hasSpeed && !hasZone) return null;
    const speed = action.max_speed_mps;
    if (hasSpeed && !(typeof speed === "number" && Number.isFinite(speed) && speed >= 0)) {
      throw invalid(`max_speed_mps must be a finite number >= 0, got ${speed}`);
    }
    if (!this.#egoRow) throw invalid(`The ego takes no traffic-policy proposal at tick ${this.#worldTick + 1}`);
    if (hasZone && !(this.#egoRow.lane_change_options ?? []).some(option => option.zone_id === action.lane_change_zone_id)) {
      throw invalid(`lane_change_zone_id ${action.lane_change_zone_id} is not among the ego's lane_change_options`);
    }
    return { agent_id: this.#egoId, ...(hasSpeed && { max_speed_mps: speed }),
      ...(hasZone && { lane_change_zone_id: action.lane_change_zone_id }) };
  }

  #input(tick) {
    return structuredClone(this.#build.schedule.get(tick) ?? { target_tick: tick });
  }

  // One world tick with the scheduled input and the ego proposal (or none). A core rejection before the step leaves the tick
  // unchanged: with a proposal it is engine_rejected_step (non-fatal); without one only the server's schedule can be at fault,
  // so it is engine_error. A throw from inside the step is engine_error too, and both end the episode.
  #advance(proposal) {
    const input = this.#input(this.#worldTick + 1);
    const proposals = proposal ? [proposal] : [];
    let decided = false;
    let result;
    try {
      result = this.#world.stepWithTrafficPolicy(input, () => {
        decided = true;
        return structuredClone(proposals);
      });
    } catch (error) {
      const rejected = !decided || error instanceof InvalidBoundaryAction;
      // Without an ego proposal the server's own scheduled input was rejected; a resend cannot change it.
      if (rejected && proposal) throw new EpisodeError("engine_rejected_step", error.message, { cause: error });
      if (rejected) {
        this.#end("engine_error");
        throw new EpisodeError("engine_error", `the scheduled input for world tick ${this.#worldTick + 1} was rejected: ` +
          error.message, { cause: error });
      }
      this.#end("engine_error");
      throw new EpisodeError("engine_error", error.message, { cause: error });
    }
    const { frame } = result;
    this.#worldTick += 1;
    this.#frames.push(frame);
    hashLine(this.#framesHash, frame);
    const line = { tick: this.#worldTick, input, proposals };
    this.#lines.push(line);
    hashLine(this.#actionsHash, line);
    this.#tracker.observe(frame, this.#worldTick);
    return result;
  }

  // The ego's policy row for the current state exists only inside the next stepWithTrafficPolicy call, before its step runs.
  // The peek makes that call with the next scheduled input and leaves it by throwing from the policy callback, so the core
  // parses the input, builds the rows and observes, but never steps. The episode test checks that empty-action frames equal
  // runBuild's on every template.
  #peek() {
    this.#policyInput = null;
    this.#egoRow = null;
    if (this.#worldTick >= this.#build.limits.durationTicks) return;
    try {
      this.#world.stepWithTrafficPolicy(this.#input(this.#worldTick + 1), policyInput => {
        this.#policyInput = policyInput;
        throw PEEK;
      });
    } catch (error) {
      if (error !== PEEK) {
        this.#end("engine_error");
        throw new EpisodeError("engine_error", `the scheduled input for tick ${this.#worldTick + 1} was rejected: ${error.message}`,
          { cause: error });
      }
    }
    this.#egoRow = this.#policyInput.vehicles.find(row => row.agent_id === this.#egoId) ?? null;
  }

  // progress_m: the gain in the ego's route_s_m since the last tick. Measured on freeway/exit-queued (seeds 2, 5, 6, 13, 16):
  // route_s_m stays continuous when a lane change swaps the route (inner>next -> middle>next), while remaining_route_m jumps
  // by about 0.1 m there. The core despawns the ego before its centre reaches the route end, so on the exit tick progress is
  // the distance the core moved it on that tick (applied speed_mps x dt). Without a row on either side it counts 0.
  #trackProgress(previous, frame = null, exited = false) {
    let progress = 0;
    if (exited) progress = (frame.applied_actions[this.#egoId]?.speed_mps ?? 0) * this.#dt;
    else if (previous && this.#egoRow) progress = this.#egoRow.route_s_m - previous.route_s_m;
    this.#progress += progress;
    this.#progressByTick[this.#worldTick % this.#progressByTick.length] = this.#progress;
    return progress;
  }

  // ego_blocked: under 1 m of cumulative progress over the last limits.egoBlockedS, once the ego has been in for that long.
  #blocked() {
    const since = this.#tracker.spawnTick;
    if (since === null || this.#worldTick - since < this.#blockedTicks) return false;
    const before = this.#progressByTick[(this.#worldTick - this.#blockedTicks) % this.#progressByTick.length];
    return this.#progress - before < EGO_BLOCKED_MIN_PROGRESS_M;
  }

  #observe() {
    return buildObservation({ frame: this.#frames.at(-1), policyInput: this.#policyInput, egoId: this.#egoId,
      radiusM: this.#radiusM, maxObjects: this.#maxObjects });
  }

  #end(reason) {
    this.#ended = true;
    this.#endReason = reason;
  }
}
