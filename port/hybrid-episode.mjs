import { createHash } from "node:crypto";

import { createExplorationTrial, HybridCorridorWorld, InvalidExplorationAction } from "../research/exploration-corridor.mjs";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { EGO_BLOCKED_MIN_PROGRESS_M, EpisodeError } from "./episode.mjs";
import { buildMap, buildObservation } from "./observation.mjs";
import { buildLongScenario } from "./suite/long-corridor.mjs";

const hashLine = (hash, row) => hash.update(`${canonicalJson(row)}\n`);
const invalidAction = message => new EpisodeError("invalid_action", message);

// L0 action -> the ego's proposal ({ agent_id, max_speed_mps }) or null, validated before the world is touched, as P1's
// Episode does. null or {} hands the ego back to the rule layer. The single-lane corridor offers no lane_change_options,
// so a lane_change_zone_id is always invalid_action (P1's check, Task 7).
function proposalOf(action, egoId) {
  if (action == null) return null;
  if (typeof action !== "object" || Array.isArray(action)) throw invalidAction("An L0 action is an object or null");
  for (const key of Object.keys(action)) {
    if (key !== "max_speed_mps" && key !== "lane_change_zone_id") throw invalidAction(`Unknown L0 action field ${key}`);
  }
  const speed = action.max_speed_mps;
  if (Object.hasOwn(action, "max_speed_mps") && !(typeof speed === "number" && Number.isFinite(speed) && speed >= 0)) {
    throw invalidAction(`max_speed_mps must be a finite number >= 0, got ${speed}`);
  }
  if (Object.hasOwn(action, "lane_change_zone_id")) {
    throw invalidAction(`lane_change_zone_id ${action.lane_change_zone_id} is not among the ego's lane_change_options`);
  }
  return Object.hasOwn(action, "max_speed_mps") ? { agent_id: egoId, max_speed_mps: speed } : null;
}

// Task 9: the recorded proposals as the hybrid's step actions (an L0 cap is a speed_caps row for the ego).
const stepActions = proposals => (proposals.length
  ? { speed_caps: proposals.map(({ agent_id, max_speed_mps }) => ({ agent_id, max_speed_mps })) } : undefined);

// The hybrid has one generated map lane shape per ID. Stitching can also give the prior terminal a successor, so an
// update includes that lane alongside new lanes and clients can replace its definition by ID.
function laneChanges(previous, next) {
  const added = next.lanes.filter(lane => {
    const old = previous.get(lane.id);
    return !old || old.successors.length !== lane.successors.length || old.successors.some((id, index) => id !== lane.successors[index]);
  });
  const ids = new Set(next.lanes.map(lane => lane.id));
  return { added: { ...next, lanes: added }, removed_lane_ids: [...previous.keys()].filter(id => !ids.has(id)) };
}

export class HybridEpisode {
  #build; #trial; #radiusM; #maxObjects; #retainActions; #hashFrames; #onFrame; #blockedTicks;
  #world; #worldTick = 0; #tickBase = 0; #lastFrame; #mapLanes;
  #framesHash; #actionsHash; #actions; #spawnTick; #progress;
  #endReason = null;

  // M4 measurement hooks (AV P2 Task 8): hashFrames: false skips the frame and action hashes (timing runs; record() is then
  // unsupported); onFrame(frame) sees every raw hybrid step result, reset steps included, after it is hashed.
  constructor({ scenarioId, seed, build, actionLevel = "L0", radiusM = 100, maxObjects = 64, retainActions = true,
    hashFrames = true, onFrame = null } = {}) {
    if (actionLevel !== "L0") throw new EpisodeError("protocol", `Unsupported action level ${actionLevel}; the hybrid serves L0 only`);
    if (!Number.isFinite(radiusM) || radiusM <= 0 || !Number.isSafeInteger(maxObjects) || maxObjects < 0) {
      throw new EpisodeError("protocol", `Invalid observation options radius_m ${radiusM}, max_objects ${maxObjects}`);
    }
    this.#build = build ?? buildLongScenario(scenarioId, seed);
    const options = this.#build.trialOptions;
    this.#trial = createExplorationTrial({ ...options, ego: { ...options.ego, radiusM } });
    this.#radiusM = radiusM;
    this.#maxObjects = maxObjects;
    this.#retainActions = retainActions;
    this.#hashFrames = hashFrames;
    this.#onFrame = onFrame;
    this.#blockedTicks = Math.round(this.#build.limits.egoBlockedS * 1e9 / this.#trial.manifest.step_ns);
  }

  get tick() { return this.#worldTick - this.#tickBase; }
  get worldTick() { return this.#worldTick; }
  get ended() { return this.#endReason !== null; }
  get endReason() { return this.#endReason; }

  frames() { throw new EpisodeError("unsupported", "The hybrid episode streams frames and cannot return their history"); }

  // The last raw exploration observation (ego mode: ego, unloaded, loaded_chunks, seam_hold, ...), for measurement. Read only.
  get exploration() { return this.#lastFrame?.observation.exploration ?? null; }

  // R12 (T5): the hybrid world's ego-mode state sizes.
  egoStateSizes() {
    if (!this.#world) throw new EpisodeError("protocol", "egoStateSizes before reset");
    return this.#world.egoStateSizes();
  }

  record() {
    if (!this.#retainActions) throw new EpisodeError("unsupported", "This hybrid episode does not retain actions");
    if (!this.#hashFrames) throw new EpisodeError("unsupported", "This hybrid episode does not hash its frames");
    if (!this.#world) throw new EpisodeError("protocol", "record before reset");
    return { actions: structuredClone(this.#actions), frames_sha256: this.#framesHash.copy().digest("hex"),
      actions_sha256: this.#actionsHash.copy().digest("hex"), scenario_sha256: this.#build.scenarioSha256 };
  }

  static replay(scenarioId, seed, actions, { scenarioSha256, build } = {}) {
    if (typeof scenarioSha256 !== "string" || !/^[0-9a-f]{64}$/.test(scenarioSha256)) {
      throw new EpisodeError("protocol", "replay needs the recorded scenario_sha256 (64 hex characters)");
    }
    const rebuilt = build ?? buildLongScenario(scenarioId, seed);
    if (scenarioSha256 !== rebuilt.scenarioSha256) {
      throw new EpisodeError("scenario_mismatch", `rebuilt ${scenarioId} seed ${seed} has scenario_sha256 ${rebuilt.scenarioSha256}, ` +
        `not the recorded ${scenarioSha256}`);
    }
    if (!Array.isArray(actions)) throw new EpisodeError("protocol", "replay needs the recorded hybrid actions");
    const radiusM = actions[0]?.input?.radius_m ?? 100;
    const options = rebuilt.trialOptions;
    const world = new HybridCorridorWorld();
    world.reset(createExplorationTrial({ ...options, ego: { ...options.ego, radiusM } }));
    const hash = createHash("sha256");
    const egoId = rebuilt.ego.id;
    for (const [index, row] of actions.entries()) {
      const { tick, input, proposals } = row ?? {};
      if (tick !== index + 1 || input?.target_tick !== tick || !Array.isArray(proposals) || proposals.length > 1 ||
        !proposals.every(proposal => proposal?.agent_id === egoId && Object.keys(proposal).length === 2 &&
          Number.isFinite(proposal.max_speed_mps) && proposal.max_speed_mps >= 0)) {
        throw new EpisodeError("protocol", `Invalid hybrid replay action at world tick ${index + 1}`);
      }
      hashLine(hash, world.step(stepActions(proposals)));
    }
    return hash.digest("hex");
  }

  reset() {
    this.#world = new HybridCorridorWorld();
    this.#world.reset(this.#trial);
    this.#worldTick = 0;
    this.#tickBase = 0;
    this.#lastFrame = null;
    this.#spawnTick = null;
    this.#progress = new Float64Array(this.#blockedTicks + 1);
    this.#framesHash = this.#hashFrames ? createHash("sha256") : null;
    this.#actionsHash = this.#hashFrames ? createHash("sha256") : null;
    this.#actions = this.#retainActions ? [] : null;
    this.#endReason = null;
    const { ego, limits } = this.#build;
    const deadline = Math.min(ego.entryTick + limits.entryCapTicks, limits.durationTicks);
    try {
      while (!this.#lastFrame?.observation.exploration.ego.observation_complete) {
        if (this.#worldTick >= deadline || this.#world.done) {
          this.#endReason = "engine_error";
          throw new EpisodeError("engine_error", `ego did not enter with a complete observation by world tick ${deadline}`);
        }
        this.#advance();
      }
    } finally {
      this.#tickBase = this.#worldTick;
    }
    if (this.#world.done) this.#endReason = this.#lastFrame.observation.exploration.ego.goal_reached ? "goal_reached" : "time_limit";
    const scene = this.#world.getScene();
    const map = buildMap(scene.map);
    this.#mapLanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    return { tick: 0, time_ns: 0, world_tick: this.#worldTick, obs: this.#observe(), map,
      scenarioSha256: this.#build.scenarioSha256 };
  }

  step(action) {
    if (!this.#world) throw new EpisodeError("protocol", "step before reset");
    if (this.ended) throw new EpisodeError("episode_ended", "episode ended", { fatal: false });
    const proposal = proposalOf(action, this.#build.ego.id);
    const previousProgress = this.#lastFrame.observation.exploration.ego.route_s_m;
    const result = this.#advance(proposal);
    const ego = result.observation.exploration.ego;
    const progress = ego.route_s_m - previousProgress;
    const blocked = this.#blockedTicks;
    const blockedSince = this.#worldTick - blocked;
    let endDetail = null;
    if (ego.goal_reached) this.#endReason = "goal_reached";
    else if (blockedSince >= this.#spawnTick && ego.route_s_m - this.#progress[blockedSince % this.#progress.length] < EGO_BLOCKED_MIN_PROGRESS_M) {
      this.#endReason = "ego_blocked";
      endDetail = `ego_blocked: under ${EGO_BLOCKED_MIN_PROGRESS_M} m of route progress over the last ${this.#build.limits.egoBlockedS} s`;
    } else if (result.done) this.#endReason = "time_limit";
    let map_update = null;
    if (result.scene_update) {
      const map = buildMap(result.scene_update.map);
      map_update = { scene_revision: result.scene_update.scene_revision, ...laneChanges(this.#mapLanes, map) };
      this.#mapLanes = new Map(map.lanes.map(lane => [lane.id, lane]));
    }
    // As P1: the core's report for the ego on this tick.
    const applied = result.applied_actions[this.#build.ego.id];
    return { tick: this.tick, world_tick: this.#worldTick, obs: this.#observe(),
      applied: { requested_speed_cap_mps: applied?.requested_speed_cap_mps ?? null,
        lane_change_request: structuredClone(applied?.lane_change_request ?? null) }, rejected: [],
      events: result.events.filter(event => Object.values(event).some(value => value === this.#build.ego.id)),
      reward_terms: { progress_m: progress }, terminated: this.#endReason === "goal_reached",
      truncated: this.#endReason === "ego_blocked" || this.#endReason === "time_limit", end_reason: this.#endReason,
      end_detail: endDetail, map_update };
  }

  // One world tick, with the ego's proposal as a speed_caps row when there is one. A proposal the hybrid refuses before
  // stepping (InvalidExplorationAction: the tick is unchanged) is engine_rejected_step, non-fatal, as in P1; any other
  // throw is engine_error and ends the episode.
  #advance(proposal = null) {
    const proposals = proposal ? [proposal] : [];
    let result;
    try {
      result = this.#world.step(stepActions(proposals));
    } catch (error) {
      if (proposal && error instanceof InvalidExplorationAction) {
        throw new EpisodeError("engine_rejected_step", error.message, { cause: error });
      }
      this.#endReason = "engine_error";
      throw new EpisodeError("engine_error", error.message, { cause: error });
    }
    this.#lastFrame = result;
    this.#worldTick = result.observation.tick;
    const ego = result.observation.exploration.ego;
    if (ego.spawned && this.#spawnTick === null) this.#spawnTick = this.#worldTick;
    this.#progress[this.#worldTick % this.#progress.length] = ego.route_s_m ?? 0;
    if (this.#framesHash) hashLine(this.#framesHash, result);
    // The first row records the radius because it changes the hybrid's completeness field and hence its raw frame hash.
    if (this.#actions || this.#actionsHash) {
      const input = { target_tick: this.#worldTick, ...(this.#worldTick === 1 && { radius_m: this.#radiusM }) };
      const line = { tick: this.#worldTick, input, proposals };
      this.#actions?.push(line);
      if (this.#actionsHash) hashLine(this.#actionsHash, line);
    }
    this.#onFrame?.(result);
    return result;
  }

  #observe() {
    const row = this.#world.egoRow();
    const obs = buildObservation({ frame: this.#lastFrame, policyInput: { vehicles: row ? [row] : [] }, egoId: this.#build.ego.id,
      radiusM: this.#radiusM, maxObjects: this.#maxObjects });
    if (obs.ego) obs.ego.observation_complete = this.#lastFrame.observation.exploration.ego.observation_complete;
    return obs;
  }
}
