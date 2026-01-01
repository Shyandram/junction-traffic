// junction-av-v1 message dispatcher (spec §5.2, docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md).
// handleMessage(state, message) returns the next state, exactly one reply and, for the server to carry out, an exit code after
// a session-ending error or close. It does no I/O of its own: the record files go through the `io` the server injects
// (port/server.mjs), so a record failure is a reply field, never a crash.
import { join } from "node:path";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { Episode, EpisodeError } from "./episode.mjs";
import { HybridEpisode } from "./hybrid-episode.mjs";
import { LongEpisode } from "./long/long-episode.mjs";
import { LATERAL_TARGET_LIMIT_M, NativeEpisode, nativeCliPath } from "./native-backend.mjs";
import { SUITE_VERSION } from "./suite/index.mjs";
import { isLongScenario } from "./suite/long-corridor.mjs";
import { isLongFreeway } from "./suite/long-freeway/index.mjs";

export const PROTOCOL_VERSION = "1.0";
const MAJOR = PROTOCOL_VERSION.split(".")[0];
export const CAPABILITIES = Object.freeze({ action_levels: ["L0"], backends: ["corridor", "hybrid"],
  observations: ["objects", "route", "map", "signals", "weather"] });
// Exit code after a session-ending error reply (plan Task 5). Ruling (Task 5 fix round 1): only protocol and version_mismatch
// end the process; engine_error is fatal to the episode, and the client may reset.
export const FATAL_EXIT_CODE = 2;
const SESSION_ENDING = new Set(["protocol", "version_mismatch"]);
// The L0 action space (spec §5.4): either field may be omitted, and an empty action hands the ego to the rule layer.
export const ACTION_SPACE = Object.freeze({ level: "L0",
  fields: { max_speed_mps: { type: "number", minimum: 0 },
    lane_change_zone_id: { type: "string", one_of: "obs.route.lane_change_options[].zone_id" } },
  omitted: "rule_layer" });
// Fields only the C++ backend serves (G32 v0.3 Task 10): `lateral_target_m` is the body-centre offset the ego steers to, in metres
// from its route lane's centreline, positive to the left (C++ `lateral_targets`). It is only in effect when the package enables
// closed_loop.interaction.lateral; the reset reply lists it in action_space.fields for a native episode and not for the JS world.
export const NATIVE_ACTION_FIELDS = Object.freeze({
  lateral_target_m: { type: "number", minimum: -LATERAL_TARGET_LIMIT_M, maximum: LATERAL_TARGET_LIMIT_M, unit: "m", native_only: true,
    requires: "closed_loop.interaction.lateral", omitted: "steer back to the lane centreline" } });
export const actionSpaceFor = episode => {
  const space = structuredClone(ACTION_SPACE);
  if (episode instanceof NativeEpisode) Object.assign(space.fields, structuredClone(NATIVE_ACTION_FIELDS));
  return space;
};

// Checks the protocol owns before the episode sees an action: a lateral target must be a finite number within the limit and the
// episode must be a native one. Returns an error message or null.
export function checkAction(episode, action) {
  if (action === null || typeof action !== "object" || Array.isArray(action) || !Object.hasOwn(action, "lateral_target_m")) return null;
  if (!(episode instanceof NativeEpisode)) return "lateral_target_m needs the C++ backend (backend \"cpp\")";
  const value = action.lateral_target_m;
  if (!(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= LATERAL_TARGET_LIMIT_M)) {
    return `lateral_target_m must be a finite number with |value| <= ${LATERAL_TARGET_LIMIT_M} m, got ${JSON.stringify(value)}`;
  }
  return null;
}

// `io` (optional): { prepareRecord(dir), writeFiles([{ path, text }]) }, both throwing on failure. `createEpisode` (optional)
// builds the Episode for a reset; tests use it to supply synthetic builds (ruling P3).
export function initialState({ engine, io = null, createEpisode = options => {
  if (isLongFreeway(options.scenarioId)) return new LongEpisode(options); // v0.5 Task 6: 1.2.0 long-distance freeway, C++ only
  if (!isLongScenario(options.scenarioId)) return new Episode(options);
  if (nativeCliPath(options) !== null) throw new Error("The C++ backend does not serve the hybrid long scenarios");
  return new HybridEpisode(options);
} }) {
  return { greeted: false, engine, io, createEpisode, episode: null, episodeId: null, episodes: 0, record: null };
}

const isRecord = value => value !== null && typeof value === "object" && !Array.isArray(value);
const idOf = message => (isRecord(message) && Object.hasOwn(message, "id") ? message.id : null);

// Spec §5.2: an error reply never advances the tick; `tick` is the episode tick (0 before the first step).
function errorReply(state, id, code, message, fatal) {
  return { type: "error", id, code, message, fatal, tick: state.episode ? state.episode.tick : 0 };
}
function fail(state, id, code, message, fatal) {
  return { state, reply: errorReply(state, id, code, message, fatal), ...(SESSION_ENDING.has(code) && { exit: FATAL_EXIT_CODE }) };
}
function episodeFailure(state, id, error) {
  if (error instanceof EpisodeError) return fail(state, id, error.code, error.message, error.fatal);
  return fail(state, id, "engine_error", `unexpected engine failure: ${error?.message ?? error}`, true);
}

function hello(state, message) {
  const { protocol_version: version } = message;
  if (typeof version !== "string" || !/^\d+\.\d+$/.test(version)) {
    return fail(state, idOf(message), "protocol", `hello needs a protocol_version "major.minor", got ${JSON.stringify(version)}`, true);
  }
  if (version.split(".")[0] !== MAJOR) {
    return fail(state, idOf(message), "version_mismatch", `server speaks ${PROTOCOL_VERSION}; client asked for ${version}`, true);
  }
  return { state: { ...state, greeted: true }, reply: { type: "hello_ok", id: idOf(message), protocol_version: PROTOCOL_VERSION,
    suite_version: SUITE_VERSION, engine: { ...state.engine }, capabilities: structuredClone(CAPABILITIES) } };
}

// Files written once the episode ends, when reset asked for options.record (spec §5.8: actions.jsonl). actions.jsonl is canonical
// JSON lines, as the bench and audit write it, so its sha256 is episode_hashes.actions_sha256 (final review fix 2).
function recordFiles(state, hashes, actions) {
  return [{ path: join(state.record, "actions.jsonl"), text: actions.map(line => `${canonicalJson(line)}\n`).join("") },
    { path: join(state.record, "episode.json"), text: `${JSON.stringify({ episode_id: state.episodeId, episode_hashes: hashes })}\n` }];
}

function reset(state, message) {
  const id = idOf(message);
  const { scenario_id: scenarioId, seed, action_level: actionLevel = "L0", options = {} } = message;
  if (!isRecord(options)) return fail(state, id, "invalid_request", "reset options must be an object", false);
  const { radius_m: radiusM = 100, max_objects: maxObjects = 64, record = null, backend } = options;
  if (record !== null && (typeof record !== "string" || record === "")) {
    return fail(state, id, "invalid_request", "options.record must be a directory path", false);
  }
  if (record !== null) {
    if (!state.io) return fail(state, id, "invalid_request", "options.record needs a server with file access", false);
    try {
      state.io.prepareRecord(record);
    } catch (error) {
      return fail(state, id, "invalid_request", `options.record ${record} is not writable: ${error.message}`, false);
    }
  }
  let episode;
  try {
    episode = state.createEpisode({ scenarioId, seed, actionLevel, radiusM, maxObjects, ...(backend !== undefined && { backend }) });
  } catch (error) {
    // An unknown scenario, a bad seed or option, or an action level P1 does not serve: the client can correct it.
    return fail({ ...state, episode: null }, id, "invalid_request", error.message, false);
  }
  const episodes = state.episodes + 1;
  const next = { ...state, episode, episodes, episodeId: `${scenarioId}@${seed}#${episodes}`, record };
  let result;
  try {
    result = episode.reset();
  } catch (error) {
    return episodeFailure(next, id, error);
  }
  return { state: next, reply: { type: "observation", id, episode_id: next.episodeId, tick: result.tick, time_ns: result.time_ns,
    world_tick: result.world_tick, scenario_sha256: result.scenarioSha256, map: result.map, obs: result.obs,
    action_space: actionSpaceFor(episode) } };
}

function step(state, message) {
  const id = idOf(message);
  const { episode } = state;
  if (!episode) return fail(state, id, "invalid_request", "step before reset", false);
  if (episode.ended) {
    return fail(state, id, "episode_ended", `episode ${state.episodeId} ended (${episode.endReason}); send reset`, false);
  }
  if (message.tick !== episode.tick + 1) {
    return fail(state, id, "tick_mismatch", `expected tick ${episode.tick + 1}, got ${JSON.stringify(message.tick)}`, false);
  }
  const actionError = checkAction(episode, message.action);
  if (actionError) return fail(state, id, "invalid_action", actionError, false);
  let result;
  try {
    result = episode.step(message.action ?? null);
  } catch (error) {
    return episodeFailure(state, id, error);
  }
  const reply = { type: "step_result", id, tick: result.tick, world_tick: result.world_tick, obs: result.obs,
    applied: result.applied, rejected: result.rejected, shield: null, events: result.events, reward_terms: result.reward_terms,
    terminated: result.terminated, truncated: result.truncated, end_reason: result.end_reason, end_detail: result.end_detail,
    map_update: result.map_update ?? null };
  if (!episode.ended) return { state, reply };
  const { actions, frames_sha256, actions_sha256, scenario_sha256 } = episode.record();
  reply.episode_hashes = { scenario_sha256, actions_sha256, frames_sha256 };
  if (state.record) {
    try {
      state.io.writeFiles(recordFiles(state, reply.episode_hashes, actions));
    } catch (error) {
      // The episode result still goes out; only the files are missing.
      reply.record_error = `writing ${state.record} failed: ${error.message}`;
    }
  }
  return { state, reply };
}

// handleMessage(state, message): `message` is a parsed object or one raw request line.
export function handleMessage(state, message) {
  if (typeof message === "string") {
    try {
      message = JSON.parse(message);
    } catch (error) {
      return fail(state, null, "protocol", `malformed JSON line: ${error.message}`, true);
    }
  }
  if (!isRecord(message) || typeof message.type !== "string") {
    return fail(state, idOf(message), "protocol", "each line must be a JSON object with a string type", true);
  }
  if (!state.greeted && message.type !== "hello") {
    return fail(state, idOf(message), "protocol", `${message.type} before hello`, true);
  }
  switch (message.type) {
    case "hello": return hello(state, message);
    case "reset": return reset(state, message);
    case "step": return step(state, message);
    case "close": return { state: { ...state, episode: null }, reply: { type: "close_ok", id: idOf(message) }, exit: 0 };
    default: return fail(state, idOf(message), "protocol", `unknown message type ${message.type}`, true);
  }
}
