// junction-av-v1 message dispatcher, without the scenarios of the suites (port/protocol.mjs has them too) (spec §5.2, docs/superpowers/specs/2026-11-24-av-evaluation-port-design.md).
// handleMessage(state, message) returns the next state, exactly one reply and, for the server to carry out, an exit code after
// a session-ending error or close. It does no I/O of its own: the record files go through the `io` the server injects
// (port/server.mjs), so a record failure is a reply field, never a crash.
import { join } from "node:path";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { EpisodeError } from "./episode-error.mjs";
import { LATERAL_TARGET_LIMIT_M, NativeEpisode } from "./native-backend.mjs";
import { buildPlace, describePlaces } from "./place.mjs";
import { SUITE_VERSION } from "./suite/on-demand.mjs";

export const PROTOCOL_VERSION = "1.0";
const MAJOR = PROTOCOL_VERSION.split(".")[0];
export const CAPABILITIES = Object.freeze({ action_levels: ["L0", "pedals"], backends: ["corridor", "hybrid"],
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
// The other fields of the C++ backend, listed for a real place.
export const NATIVE_PLACE_FIELDS = Object.freeze({
  lateral_target_m: { type: "number", minimum: -LATERAL_TARGET_LIMIT_M, maximum: LATERAL_TARGET_LIMIT_M, unit: "m", native_only: true,
    clamped_to: "the body stays inside its lane; 0 in a junction", omitted: "steer back to the lane centreline" },
  target_speed_mps: { type: "number", minimum: 0, unit: "m/s", native_only: true },
  acceleration_mps2: { type: "number", unit: "m/s^2", native_only: true } });
// action_level "pedals" (a real place, C++ backend): the car's own steering wheel and pedals, asked for every step.
export const PEDALS_ACTION_SPACE = Object.freeze({ level: "pedals",
  fields: { steer_rad: { type: "number", unit: "rad at the road wheels, left positive", clamped_to: "the car's own lock" },
    throttle: { type: "number", minimum: 0, maximum: 1 }, brake: { type: "number", minimum: 0, maximum: 1 } },
  omitted: "a field left out, or a null action, keeps its last value (0 at the start)" });
export const actionSpaceFor = (episode, { place = false, level = "L0" } = {}) => {
  if (level === "pedals") return structuredClone(PEDALS_ACTION_SPACE);
  const space = structuredClone(ACTION_SPACE);
  // At a real place the core takes a lateral target for the driven car alone, without closed_loop.interaction.lateral.
  if (episode instanceof NativeEpisode) Object.assign(space.fields, structuredClone(place ? NATIVE_PLACE_FIELDS : NATIVE_ACTION_FIELDS));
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

/** The episode of a reset at a real place, which needs no scenario of the suite. */
export function placeEpisode(options) {
  if (options.backend !== undefined && options.backend !== "cpp") throw new Error("A real place needs the C++ backend (backend \"cpp\")");
  return new NativeEpisode({ ...options, backend: "cpp", build: buildPlace(options.place) });
}

// `io` (optional): { prepareRecord(dir), writeFiles([{ path, text }]) }, both throwing on failure. `createEpisode` builds the Episode
// for a reset: port/protocol.mjs gives the one that knows every scenario, port/server.mjs one that loads them when one is asked for;
// tests supply synthetic builds (ruling P3).
export function initialState({ engine, io = null, createEpisode }) {
  return { greeted: false, engine, io, createEpisode, episode: null, episodeId: null, episodes: 0, record: null, frames: false };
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
  const { scenario_id: scenarioId, seed, place, action_level: actionLevel = "L0", options = {} } = message;
  if (place !== undefined && scenarioId !== undefined) return fail(state, id, "invalid_request", "give either scenario_id or place", false);
  if (!isRecord(options)) return fail(state, id, "invalid_request", "reset options must be an object", false);
  // frames: the replies also carry the core's own frame (and the reset its scene record), which a camera draws from (port/camera/).
  const { radius_m: radiusM = 100, max_objects: maxObjects = 64, record = null, backend,
    end_on_collision: endOnCollision, route_points: routePoints, frames = false } = options;
  for (const [name, value] of [["end_on_collision", endOnCollision], ["route_points", routePoints]]) {
    if (value !== undefined && (typeof value !== "boolean" || place === undefined)) {
      return fail(state, id, "invalid_request", `options.${name} is true or false, at a real place only`, false);
    }
  }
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
  state.episode?.close?.(); // a drive left unfinished: its core process ends here
  let episode;
  try {
    episode = state.createEpisode({ scenarioId, seed, actionLevel, radiusM, maxObjects, ...(backend !== undefined && { backend }),
      ...(place !== undefined && { place }), ...(endOnCollision !== undefined && { endOnCollision }),
      ...(routePoints !== undefined && { routePoints }) });
  } catch (error) {
    // An unknown scenario, a bad seed or option, or an action level P1 does not serve: the client can correct it.
    return fail({ ...state, episode: null }, id, "invalid_request", error.message, false);
  }
  if (frames && !(episode instanceof NativeEpisode)) return fail({ ...state, episode: null }, id, "invalid_request", "options.frames needs the C++ backend", false);
  const episodes = state.episodes + 1;
  const next = { ...state, episode, episodes, episodeId: place === undefined ? `${scenarioId}@${seed}#${episodes}` :
    `place:${place.id ?? "area"}@${place.seed ?? 1}#${episodes}`, record, frames };
  let result;
  try {
    result = episode.reset();
  } catch (error) {
    episode.close?.();
    return episodeFailure(next, id, error);
  }
  return { state: next, reply: { type: "observation", id, episode_id: next.episodeId, tick: result.tick, time_ns: result.time_ns,
    world_tick: result.world_tick, scenario_sha256: result.scenarioSha256, map: result.map, obs: result.obs,
    action_space: actionSpaceFor(episode, { place: place !== undefined, level: actionLevel }), ...(result.place && { place: result.place }),
    ...(frames && { scene: episode.scene, frame: episode.latest }) } };
}

// Real places only: what there is to choose from before a reset. No episode is made or changed.
function describe(state, message) {
  const id = idOf(message);
  try {
    return { state, reply: { type: "description", id, ...describePlaces(message.place) } };
  } catch (error) {
    return fail(state, id, "invalid_request", error.message, false);
  }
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
    map_update: result.map_update ?? null, ...(result.incidents && { incidents: result.incidents, judged: result.judged }),
    ...(state.frames && { frame: episode.latest }) };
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
    case "describe": return describe(state, message);
    case "step": return step(state, message);
    case "close":
      state.episode?.close?.();
      return { state: { ...state, episode: null }, reply: { type: "close_ok", id: idOf(message) }, exit: 0 };
    default: return fail(state, idOf(message), "protocol", `unknown message type ${message.type}`, true);
  }
}
