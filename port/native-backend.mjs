// Native (C++) backend for the junction-av-v1 episode. The same L0 episode API as port/episode.mjs, but the world is the C++
// traffic core (native/core/world, `junction_core_cli --stdin-actions`) run as a child process. Selected by
// `new Episode({ backend: "cpp" })` or by the environment variable JUNCTION_CORE_CLI=<path to junction_core_cli>; `backend: "js"`
// forces the JS CorridorWorld even when the variable is set. The JS path stays the default.
//
// Each step writes one action line to the child (the scheduled boundary input plus the ego controls) and reads one frame line.
// The IO is synchronous, as the Episode API is: the child talks over two FIFOs that are read and written with fs.readSync and
// fs.writeSync (a non-blocking read polled with Atomics.wait), so no event loop turn is needed.
//
// Differences from the JS backend (known gaps, see port/README.md):
// - The C++ core has no traffic-policy rows, so obs.route is rebuilt from the frame and the map: route_lane_ids is a BFS over lane
//   successors, lane_change_options are the map's lane_change_zones on the ego's lane, route_s_m is the ego's integrated distance,
//   remaining_route_m is null and there is no next movement or next signal group.
// - The v0 traffic templates can be built by ID. An unsupported scenario fails reset with code "unsupported" and the core's message.
// - Extra native-only action fields: target_speed_mps (C++ target_speeds), acceleration_mps2 (C++ accelerations) and lateral_target_m
//   (C++ lateral_targets: the body-centre offset in metres from the route lane centreline, positive to the left; it needs
//   closed_loop.interaction.lateral in the package, else the core ignores it and `applied.lateral_offset_m` stays null; at a real
//   place the core takes it for the driven car alone and holds it inside its lane).
//   max_speed_mps stays the L0 speed cap (speed_caps), so the rule layer still follows and brakes.
// - A real place (build.place, port/place.mjs): the package is the build's own files, the core also reports the driven car's route
//   after each frame (--driven), and the observation says more (port/place-observation.mjs). Frames are not kept (the hashes are).
// - record() works; replay() and runOut() are not supported. Frames are the C++ protocol-1 frames.
import { offRoadMeter } from "./off-road.mjs";
import { spawn, execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { closeSync, constants, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, rmSync, writeFileSync, writeSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { waitText } from "../studio/js/drive-info.js";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { canonicalText } from "./canonical-text.mjs";
import { EGO_BLOCKED_MIN_PROGRESS_M, EpisodeError } from "./episode-error.mjs";
import { buildMap, buildObservation } from "./observation.mjs";
import { mapToDriven, placeMap, placeSummary, segmentKey, zonePieces } from "./place-map.mjs";
import { createIncidentJudge, createPlaceInformer, judgedTypes } from "./place-observation.mjs";
import { createEgoTracker } from "./ego-tracker.mjs";
import { buildScenario } from "./suite/on-demand.mjs";
import { visibilityScene } from "./visibility.mjs";

const ENV_CLI = "JUNCTION_CORE_CLI";
const READ_TIMEOUT_MS = 120_000;
// How many ticks may wait in the core's input while nobody acts yet: a few hundred bytes, far less than a pipe holds.
const AHEAD_TICKS = 16;
const ACTION_KEYS = new Set(["max_speed_mps", "lane_change_zone_id", "target_speed_mps", "acceleration_mps2", "lateral_target_m"]);
// Largest |lateral_target_m| the port accepts: two lane widths of the demonstration roads (3.5 m); the core takes any finite offset and
// limits the steering itself (native/core/world/interaction.cpp), so this only rejects typos.
export const LATERAL_TARGET_LIMIT_M = 7;
const SIDECARS = [["signals", "signalIntervals"], ["signal_faults", "signalFaults"], ["closures", "closures"], ["parking", "parking"],
  ["pedestrians", "pedestrians"], ["weather", "weather"], ["range_sensors", "range_sensors"],
  ["driver_visibility", "driver_visibility"], ["driver_response", "driver_response"], ["emergency_response", "emergency_response"]];

// The path of junction_core_cli an episode with these options uses, or null for the JS backend.
export function nativeCliPath({ backend, cliPath } = {}) {
  if (backend === "js") return null;
  const path = cliPath ?? process.env[ENV_CLI];
  if (backend === "cpp") {
    if (!path) throw new EpisodeError("unsupported", `backend "cpp" needs the junction_core_cli path in ${ENV_CLI} (or option cliPath)`);
    return path;
  }
  if (backend !== undefined && backend !== null) throw new EpisodeError("protocol", `Unknown backend ${JSON.stringify(backend)}; use "js" or "cpp"`);
  // JUNCTION_CORE_CLI only names the binary (the studio sets it too); the default backend stays JS unless JUNCTION_PORT_BACKEND=cpp.
  return process.env.JUNCTION_PORT_BACKEND === "cpp" ? (process.env[ENV_CLI] || null) : null;
}

const sha = () => createHash("sha256");
const hashLine = (hash, row) => hash.update(`${canonicalJson(row)}\n`);
const sleeper = new Int32Array(new SharedArrayBuffer(4));

const live = new Set();
let exitHookInstalled = false;
function track(process_) {
  live.add(process_);
  if (exitHookInstalled) return;
  exitHookInstalled = true;
  process.on("exit", () => { for (const item of live) item.close(); });
}

// One junction_core_cli child with synchronous line IO.
class NativeProcess {
  #dir; #child = null; #inFd = -1; #outFd = -1; #errPath; #buffer = Buffer.alloc(0); #chunk = Buffer.alloc(1 << 16); #closed = false;

  // files: the package as [name, text] (a real place); without it the package is written from the scenario (the templates).
  constructor(cliPath, scenario, { files = null, driven = null } = {}) {
    this.#dir = mkdtempSync(join(tmpdir(), "junction-native-"));
    const pack = join(this.#dir, "package");
    mkdirSync(pack);
    if (files) for (const [name, text] of files) writeFileSync(join(pack, name), text);
    else writePackage(scenario, pack);
    const inPath = join(this.#dir, "in.fifo"), outPath = join(this.#dir, "out.fifo");
    this.#errPath = join(this.#dir, "stderr.txt");
    execFileSync("mkfifo", [inPath, outPath]);
    // Parent keeps the write end of `in` and a non-blocking read end of `out`; the child gets the other two ends as stdin/stdout.
    this.#inFd = openSync(inPath, constants.O_RDWR);
    const childIn = openSync(inPath, constants.O_RDONLY);
    this.#outFd = openSync(outPath, constants.O_RDONLY | constants.O_NONBLOCK);
    const childOut = openSync(outPath, constants.O_WRONLY);
    const childErr = openSync(this.#errPath, "w");
    try {
      this.#child = spawn(cliPath, [pack, "--stdin-actions", ...(driven ? ["--driven", driven] : [])], { stdio: [childIn, childOut, childErr] });
      this.#child.on("error", () => {});
      this.#child.unref();
    } finally {
      closeSync(childIn); closeSync(childOut); closeSync(childErr);
    }
    track(this);
  }

  get pid() { return this.#child?.pid ?? null; }

  stderr() {
    try { return readFileSync(this.#errPath, "utf8").trim(); } catch { return ""; }
  }

  write(text) {
    if (this.#closed) throw new EpisodeError("engine_error", "native core process is closed");
    const data = Buffer.from(`${text}\n`);
    let offset = 0;
    while (offset < data.length) offset += writeSync(this.#inFd, data, offset);
  }

  // One line, or null when the child closed its output (it exited).
  readLine() {
    const deadline = Date.now() + READ_TIMEOUT_MS;
    for (;;) {
      const newline = this.#buffer.indexOf(10);
      if (newline >= 0) {
        const line = this.#buffer.subarray(0, newline).toString("utf8");
        this.#buffer = this.#buffer.subarray(newline + 1);
        return line;
      }
      let count;
      try {
        count = readSync(this.#outFd, this.#chunk);
      } catch (error) {
        if (error.code !== "EAGAIN") throw error;
        if (Date.now() > deadline) throw new EpisodeError("engine_error", `native core gave no output for ${READ_TIMEOUT_MS / 1000} s`);
        Atomics.wait(sleeper, 0, 0, 0.1);
        continue;
      }
      if (count === 0) return null;
      this.#buffer = Buffer.concat([this.#buffer, this.#chunk.subarray(0, count)]);
    }
  }

  close() {
    if (this.#closed) return;
    this.#closed = true;
    live.delete(this);
    try { this.#child?.kill("SIGKILL"); } catch { /* already gone */ }
    for (const fd of [this.#inFd, this.#outFd]) { try { closeSync(fd); } catch { /* closed */ } }
    try { rmSync(this.#dir, { recursive: true, force: true }); } catch { /* best effort */ }
  }
}

// writeCorridorPackage (research/corridor-package.mjs), synchronously and into an existing empty directory.
function writePackage(scenario, dir) {
  const closedLoop = { ...scenario.manifest.closed_loop, demand: "arrivals.json" };
  const manifest = { ...scenario.manifest, map: "map.json", closed_loop: closedLoop };
  const documents = [["map.json", scenario.map], ["arrivals.json", scenario.arrivals ?? []]];
  for (const [key, property] of SIDECARS) {
    if (scenario[property] === undefined) delete closedLoop[key];
    else {
      closedLoop[key] = `${key}.json`;
      documents.push([`${key}.json`, scenario[property]]);
    }
  }
  for (const [name, value] of documents) writeFileSync(join(dir, name), `${JSON.stringify(value)}\n`);
  writeFileSync(join(dir, "manifest.json"), `${JSON.stringify(manifest)}\n`);
}

function routeLaneIds(map, start, end) {
  const lanes = new Map(map.lanes.map(lane => [lane.id, lane]));
  const previous = new Map([[start, null]]);
  const queue = [start];
  for (let head = 0; head < queue.length; head++) {
    const id = queue[head];
    if (id === end) {
      const path = [];
      for (let at = id; at !== null; at = previous.get(at)) path.unshift(at);
      return path;
    }
    for (const next of lanes.get(id)?.successors ?? []) if (!previous.has(next)) { previous.set(next, id); queue.push(next); }
  }
  return start === end ? [start] : [start, end];
}

// Whom the car waits for (world/driven_report.cpp "wait"). A vehicle the driver cannot see is not named unless ground_truth.
export function waitingFor(wait, objects, groundTruth) {
  if (!wait) return null;
  const { reason, vehicle_id: id, movement_id, light } = wait;
  const seen = id && (groundTruth || (objects ?? []).some(object => object.id === id && object.visible !== false));
  const told = { reason, ...(seen && { vehicle_id: id }), ...(id && !seen && { unseen_vehicle: true }),
    ...(movement_id && { movement_id }), ...(light && { light }) };
  return { ...told, text: waitText(told) };
}

function heldOutside(outside) {
  const rows = [...outside].sort((a, b) => b[1].ticks - a[1].ticks);
  return rows.length ? `; what kept it outside: ${rows.map(([key, { ticks, vehicle, first }]) => {
    const [reason, then] = key.split(">");
    return `${key} ${ticks} ticks, ${waitText({ reason, vehicle_id: vehicle })}${then ? `，排第一的：${waitText({ reason: then, vehicle_id: first })}` : ""}`;
  }).join("; ")}` : "";
}

export class NativeEpisode {
  #build; #cliPath; #egoId; #egoCruiseMps = null; #radiusM; #maxObjects; #blockedTicks; #dt; #routeIds; #retain; #longRun; #latest = null;
  #native = null; #sentTick = 0; #worldTick = 0; #tickBase = 0; #frames = []; #lines = []; #framesHash = null; #actionsHash = null;
  #tracker = null; #egoRow = null; #policyInput = null; #progress = 0; #progressByTick = null; #ended = false; #endReason = null;
  #place = null; #map = null; #inform = null; #driven = null; #scene = null;
  #runs = new Map(); // zonePieces
  #pedals = null; // action_level "pedals": what is held, {steer_rad, throttle, brake}
  #timing = null; // milliseconds by part, see `timing`
  #offRoad = null; // pedals level: {meter, now_m, distance_m, duration_s}
  #judge = null; #endOnCollision; // a real place

  constructor({ scenarioId, seed, build, actionLevel = "L0", radiusM = 100, maxObjects = 64, backend, cliPath, retain = true, longRun = false,
    endOnCollision = true, routePoints = false } = {}) {
    if (actionLevel !== "L0" && !(actionLevel === "pedals" && build?.place)) {
      throw new EpisodeError("protocol", `Unsupported action level ${actionLevel}; L0 everywhere, "pedals" at a real place only`);
    }
    if (!(Number.isFinite(radiusM) && radiusM > 0) || !(Number.isSafeInteger(maxObjects) && maxObjects >= 0)) {
      throw new EpisodeError("protocol", `Invalid observation options radius_m ${radiusM}, max_objects ${maxObjects}`);
    }
    this.#cliPath = nativeCliPath({ backend: backend ?? "cpp", cliPath });
    this.#build = build ?? buildScenario(scenarioId, seed);
    this.#egoId = this.#build.ego.id;
    // obs.route.cruise_speed_mps: the JS backend reports `agent.cruise`, the `desired_mps` of the agent's arrival (research/corridor-world.mjs:481 and :4504), so the ego's is
    // the desired_mps of the ego's arrival: in the per-tick schedule (v0 and v1 templates, the long-freeway suite) or in scenario.arrivals (the freeway templates put it there).
    // null when the build has none.
    const egoArrival = [...(this.#build.schedule?.values() ?? []).flatMap(input => input.arrivals ?? []), ...(this.#build.scenario?.arrivals ?? [])].find(row => row.id === this.#egoId);
    this.#egoCruiseMps = Number.isFinite(egoArrival?.desired_mps) ? egoArrival.desired_mps : null;
    this.#pedals = actionLevel === "pedals" ? { steer_rad: 0, throttle: 0, brake: 0 } : null;
    this.#radiusM = radiusM;
    this.#endOnCollision = endOnCollision !== false;
    this.#maxObjects = maxObjects;
    // v0.5 Task 6 (all off by default, the default path is byte for byte the old one): retain false keeps no frames and no action lines
    // (the hashes are still computed, the latest frame stays in `latest`); longRun true lets step(action, { extra }) add arrivals and retire.
    this.#retain = retain !== false;
    this.#longRun = longRun === true;
    const stepNs = this.#build.scenario.manifest.step_ns;
    this.#dt = stepNs / 1e9;
    if (this.#build.place) {
      const { place, files } = this.#build;
      this.#place = place;
      this.#map = mapToDriven(files);
      this.#egoCruiseMps = this.#build.ego.desired_mps;
      this.#runs = zonePieces(this.#map);
      this.#inform = createPlaceInformer({ map: this.#map, egoId: this.#egoId, stepS: this.#dt, signalTiming: place.signalTiming, groundTruth: place.groundTruth, routePoints,
        visibility: place.visibility ? visibilityScene(place.surroundings, this.#map.coordinate_frame.origin, place.country, place.footprints) : null });
    }
    this.#blockedTicks = Math.round(this.#build.limits.egoBlockedS * 1e9 / stepNs);
    const { route } = this.#build.ego;
    this.#routeIds = route && !this.#place ? routeLaneIds(this.#build.scenario.map, route.start_lane_id, route.end_lane_id) : [];
  }

  // An object to add up in what a step's time goes on, in milliseconds (port/measure/av-speed.mjs). Nothing is timed without it.
  set timing(into) { this.#timing = into; }
  get tick() { return this.#worldTick - this.#tickBase; }
  get worldTick() { return this.#worldTick; }
  get ended() { return this.#ended; }
  get endReason() { return this.#endReason; }
  get pid() { return this.#native?.pid ?? null; }
  get latest() { return this.#latest; }
  get scene() { return this.#scene; } // the core's scene record, the first line of a replay (studio/place-drive-worker.mjs)
  frames() { return [...this.#frames]; }

  record() {
    if (!this.#framesHash) throw new EpisodeError("protocol", "record before reset");
    return { actions: structuredClone(this.#lines), frames_sha256: this.#framesHash.copy().digest("hex"),
      actions_sha256: this.#actionsHash.copy().digest("hex"), scenario_sha256: this.#build.scenarioSha256 };
  }

  static replay() { throw new EpisodeError("unsupported", "The native backend does not support replay"); }
  static runOut() { throw new EpisodeError("unsupported", "The native backend does not support runOut"); }

  close() { this.#native?.close(); }

  reset() {
    this.close();
    const { scenario, ego, limits } = this.#build;
    this.#worldTick = 0; this.#sentTick = 0; this.#tickBase = 0; this.#frames = []; this.#lines = []; this.#latest = null;
    this.#framesHash = sha(); this.#actionsHash = sha();
    this.#tracker = createEgoTracker(this.#build, this.#egoId);
    this.#egoRow = null; this.#policyInput = null; this.#progress = 0;
    this.#progressByTick = new Float64Array(this.#blockedTicks + 1);
    this.#ended = false; this.#endReason = null;
    this.#driven = null;
    this.#judge = this.#place ? createIncidentJudge({ map: this.#map, egoId: this.#egoId, stepS: this.#dt, pedals: Boolean(this.#pedals) }) : null;
    if (this.#pedals) this.#pedals = { steer_rad: 0, throttle: 0, brake: 0 };
    this.#offRoad = this.#pedals && { meter: offRoadMeter(this.#map), now_m: 0, distance_m: 0, duration_s: 0 };
    this.#native = new NativeProcess(this.#cliPath, scenario, this.#place ? { files: this.#build.files, driven: this.#egoId } : {});
    try {
      // The core's scene record and its tick-0 frame.
      const scene = this.#readJson("scene");
      if (scene.type !== "scene") throw new EpisodeError("engine_error", `native core sent ${scene.type} instead of the scene record`);
      this.#scene = scene;
      const first = this.#readJson("initial frame");
      this.#frames0 = first;
      this.#readDriven(0);
      if (this.#timing) Object.assign(this.#timing, { started_at: performance.now(), core_ms: 0, parse_ms: 0 }); // from here on: warm-up
      const deadline = Math.min(ego.entryTick + limits.entryCapTicks, limits.durationTicks);
      const outside = new Map(); // why a due arrival stayed outside: reason -> ticks and the last vehicle named
      while (this.#tracker.spawnTick === null) {
        const entry = this.#driven?.entry;
        if (entry) {
          // behind others at the entrance: by what keeps the first of them out
          const key = entry.first_reason ? `${entry.reason}>${entry.first_reason}` : entry.reason;
          outside.set(key, { ticks: (outside.get(key)?.ticks ?? 0) + 1, vehicle: entry.vehicle_id, first: entry.first_vehicle_id });
        }
        if (this.#worldTick >= deadline) {
          this.#end("engine_error");
          throw new EpisodeError("engine_error", `ego did not enter within ${deadline - ego.entryTick} ticks of its entry tick ` +
            `${ego.entryTick} (stopped at world tick ${this.#worldTick}; ${this.#tracker.summary(this.#worldTick).reason})` + heldOutside(outside));
        }
        if (this.#place) this.#sendAhead(ego.entryTick - 1);
        this.#advance({});
      }
    } catch (error) {
      this.#tickBase = this.#worldTick;
      this.close();
      throw error;
    }
    this.#refreshEgo(null);
    if (this.#worldTick >= limits.durationTicks) this.#end("time_limit");
    this.#tickBase = this.#worldTick;
    return { tick: 0, time_ns: 0, world_tick: this.#worldTick, obs: this.#observe(), map: this.#place ? placeMap(this.#map) : buildMap(this.#build.scenario.map),
      scenarioSha256: this.#build.scenarioSha256, ...(this.#place && { place: placeSummary(this.#build) }) };
  }

  #frames0 = null;

  #readDriven(tick) {
    if (!this.#place) return;
    const line = this.#readJson(`driven-car report ${tick}`);
    if (line.type !== "driven" || line.tick !== tick) this.#fail(`expected the driven-car report of tick ${tick}, got ${line.type} ${line.tick}`);
    this.#driven = line;
  }

  step(action, { extra = null } = {}) {
    if (!this.#native) throw new EpisodeError("protocol", "step before reset");
    if (extra !== null && !this.#longRun) throw new EpisodeError("protocol", "step with extra needs the longRun option");
    if (this.#ended) throw new EpisodeError("episode_ended", "episode ended", { fatal: false });
    const { controls, proposal } = this.#controls(action);
    const previous = this.#egoRow;
    const stationBefore = this.#driven?.station_m ?? null;
    const before = this.#latest ?? this.#frames0, drivenBefore = this.#driven;
    const frame = this.#advance(controls, proposal, extra);
    // The C++ core reports an ego that reaches its lane end as a despawn event with an empty boundary.exited (gap in the core), so
    // both count.
    // At a place recovery can also take a car off the road, so only a completed route is an arrival there.
    const despawn = frame.events.find(event => event.type === "despawn" && event.agent_id === this.#egoId);
    const exited = (frame.boundary?.exited ?? []).some(row => row.id === this.#egoId) ||
      Boolean(despawn && (!this.#place || despawn.reason === "route_completed"));
    const progress = this.#refreshEgo(previous, frame, exited, this.#pedals && this.#driven?.on_road && stationBefore !== null ?
      Math.max(0, this.#driven.station_m - stationBefore) : null);
    const ego = frame.applied_actions?.[this.#egoId];
    const body = this.#offRoad && frame.observation.agents.find(row => row.id === this.#egoId);
    if (body) {
      const meter = this.#offRoad;
      meter.now_m = meter.meter(body.position_m);
      if (meter.now_m > 0) {
        meter.duration_s += this.#dt;
        meter.distance_m += Math.hypot(...body.velocity_mps) * this.#dt;
      }
    }
    const incidents = this.#judge?.({ events: frame.events, before, frame, drivenBefore, driven: this.#driven,
      offRoadM: this.#offRoad?.now_m ?? 0 });
    let endReason = null, endDetail = null;
    // Native-only: the C++ core detects contacts itself, so an ego contact ends the episode (terminated).
    const egoContact = frame.events.find(event => event.type === "contact" && (event.agent_ids ?? []).includes(this.#egoId));
    if (exited) endReason = "goal_reached";
    else if (despawn && this.#place && !(egoContact && this.#endOnCollision)) {
      endReason = "scenario_ended";
      endDetail = `scenario_ended: the core removed the car (${despawn.reason})`;
    } else if (egoContact && this.#endOnCollision) {
      endReason = "ego_collision";
      endDetail = `ego_collision: ${egoContact.kind ?? "contact"} with ${egoContact.agent_ids.filter(id => id !== this.#egoId).join(",") || "object"} ` +
        `at ${(egoContact.relative_speed_mps ?? 0).toFixed(2)} m/s (${egoContact.severity ?? "unrated"})`;
    } else if (this.#blocked()) {
      endReason = "ego_blocked";
      endDetail = `ego_blocked: under ${EGO_BLOCKED_MIN_PROGRESS_M} m of route progress over the last ` +
        `${this.#build.limits.egoBlockedS} s; ${this.#tracker.summary(this.#worldTick).reason}`;
    } else if (this.#worldTick >= this.#build.limits.durationTicks || frame.done) {
      endReason = "time_limit";
      endDetail = this.#tracker.summary(this.#worldTick).reason;
    }
    if (endReason) this.#end(endReason);
    return {
      ...(incidents && { incidents, judged: judgedTypes({ pedals: Boolean(this.#pedals), onRoute: this.#driven?.on_route !== false }) }),
      tick: this.tick, world_tick: this.#worldTick, obs: this.#observe(),
      applied: { requested_speed_cap_mps: ego?.requested_speed_cap_mps ?? null,
        lane_change_request: structuredClone(ego?.lane_change_request ?? null),
        requested_target_speed_mps: ego?.requested_target_speed_mps ?? null,
        requested_acceleration_mps2: ego?.requested_acceleration_mps2 ?? null,
        requested_lateral_offset_m: ego?.requested_lateral_offset_m ?? null, lateral_offset_m: ego?.lateral_offset_m ?? null,
        lateral_rate_limited: ego?.lateral_rate_limited ?? null, ...(this.#pedals && { ...this.#pedals }) },
      rejected: [], events: frame.events.filter(event => Object.values(event).includes(this.#egoId) ||
        (event.agent_ids ?? []).includes(this.#egoId)),
      reward_terms: { progress_m: progress },
      terminated: endReason === "goal_reached" || endReason === "ego_collision",
      truncated: endReason === "ego_blocked" || endReason === "time_limit" || endReason === "scenario_ended",
      end_reason: endReason, end_detail: endDetail,
    };
  }

  // L0 action (plus the native-only target_speed_mps / acceleration_mps2) -> C++ controls for the ego, validated before the
  // core is touched. null or {} leaves the ego to the rule layer.
  #controls(action) {
    const invalid = message => new EpisodeError("invalid_action", message);
    if (this.#pedals) return this.#pedalControls(action ?? {}, invalid);
    if (action === null || action === undefined) return { controls: {}, proposal: null };
    if (typeof action !== "object" || Array.isArray(action)) throw invalid("An L0 action is an object or null");
    for (const key of Object.keys(action)) if (!ACTION_KEYS.has(key)) throw invalid(`Unknown L0 action field ${key}`);
    const has = key => Object.hasOwn(action, key);
    if (!Object.keys(action).length) return { controls: {}, proposal: null };
    if (has("lateral_target_m")) {
      const value = action.lateral_target_m;
      if (!(typeof value === "number" && Number.isFinite(value) && Math.abs(value) <= LATERAL_TARGET_LIMIT_M)) {
        throw invalid(`lateral_target_m must be a finite number with |value| <= ${LATERAL_TARGET_LIMIT_M} m, got ${value}`);
      }
    }
    for (const key of ["max_speed_mps", "target_speed_mps", "acceleration_mps2"]) {
      if (!has(key)) continue;
      const value = action[key];
      if (!(typeof value === "number" && Number.isFinite(value) && (key === "acceleration_mps2" || value >= 0))) {
        throw invalid(`${key} must be a finite number${key === "acceleration_mps2" ? "" : " >= 0"}, got ${value}`);
      }
    }
    if (has("acceleration_mps2") && (has("max_speed_mps") || has("target_speed_mps"))) {
      throw invalid("acceleration_mps2 cannot be combined with max_speed_mps or target_speed_mps");
    }
    if (has("max_speed_mps") && has("target_speed_mps")) throw invalid("max_speed_mps cannot be combined with target_speed_mps");
    if (!this.#egoRow) throw invalid(`The ego takes no control at tick ${this.#worldTick + 1}`);
    if (has("lane_change_zone_id") && !(this.#egoRow.lane_change_options ?? []).some(option => option.zone_id === action.lane_change_zone_id)) {
      throw invalid(`lane_change_zone_id ${action.lane_change_zone_id} is not among the ego's lane_change_options`);
    }
    const id = this.#egoId;
    const controls = {
      ...(has("max_speed_mps") && { speed_caps: [{ agent_id: id, max_speed_mps: action.max_speed_mps }] }),
      ...(has("target_speed_mps") && { target_speeds: [{ agent_id: id, speed_mps: action.target_speed_mps }] }),
      ...(has("acceleration_mps2") && { accelerations: [{ agent_id: id, acceleration_mps2: action.acceleration_mps2 }] }),
      ...(has("lane_change_zone_id") && { lane_change_requests: [{ agent_id: id, zone_id: action.lane_change_zone_id }] }),
      ...(has("lateral_target_m") && { lateral_targets: [{ agent_id: id, offset_m: action.lateral_target_m }] }),
    };
    return { controls, proposal: { agent_id: id, ...action } };
  }

  // Pedals level: the car is driven by its own vehicle from the first step on; what is not said is held.
  #pedalControls(action, invalid) {
    if (typeof action !== "object" || Array.isArray(action)) throw invalid("A pedals action is an object or null");
    const next = { ...this.#pedals };
    for (const [key, value] of Object.entries(action)) {
      if (!Object.hasOwn(next, key)) throw invalid(`Unknown pedals action field ${key}; steer_rad, throttle, brake`);
      if (!(typeof value === "number" && Number.isFinite(value) && (key === "steer_rad" || value >= 0 && value <= 1))) {
        throw invalid(`${key} must be a finite number${key === "steer_rad" ? "" : " from 0 to 1"}, got ${value}`);
      }
      next[key] = value;
    }
    if (!this.#egoRow) throw invalid(`The ego takes no control at tick ${this.#worldTick + 1}`);
    this.#pedals = next;
    return { controls: { driven_controls: [{ agent_id: this.#egoId, ...next }] }, proposal: { agent_id: this.#egoId, ...next } };
  }

  // Before its entry tick the car is not there and nobody acts, so at a place those ticks can be sent before the frames of the ones
  // before them are read: the core works on the next while this process reads the last. Same input, same frames.
  #sendAhead(last) {
    while (this.#sentTick < Math.min(last, this.#worldTick + AHEAD_TICKS)) {
      const tick = this.#sentTick + 1;
      this.#send(tick, this.#inputOf(tick));
    }
  }

  #inputOf(tick) { return structuredClone(this.#build.schedule.get(tick) ?? { target_tick: tick }); }

  #send(tick, input) {
    try {
      this.#native.write(JSON.stringify(input));
    } catch (error) {
      this.#fail(`could not send tick ${tick}: ${error.message}`, error);
    }
    this.#sentTick = tick;
  }

  // One world tick: write the scheduled input with the controls, read the frame.
  #advance(controls, proposal = null, extra = null) {
    const tick = this.#worldTick + 1;
    const input = this.#inputOf(tick);
    if (extra) {
      if (extra.arrivals?.length) input.arrivals = [...(input.arrivals ?? []), ...structuredClone(extra.arrivals)];
      if (extra.retire?.length) input.retire = [...(input.retire ?? []), ...extra.retire];
    }
    const sent = { ...input };
    for (const [key, rows] of Object.entries(controls)) sent[key] = [...(input[key] ?? []), ...rows];
    if (tick > this.#sentTick) this.#send(tick, sent);
    const frame = this.#readJson(`frame ${tick}`);
    if (frame.type !== "frame") this.#fail(`expected frame ${tick}, got a ${frame.type} record`);
    this.#worldTick = tick;
    this.#latest = frame;
    this.#readDriven(tick);
    if (this.#retain && !this.#place) this.#frames.push(frame);
    this.#timed("hash_ms", () => this.#framesHash.update(`${canonicalText(frame)}\n`));
    const line = { tick, input, proposals: proposal ? [proposal] : [] };
    if (this.#retain) this.#lines.push(line);
    hashLine(this.#actionsHash, line);
    this.#tracker.observe(frame, tick);
    return frame;
  }

  #timed(part, run) {
    if (!this.#timing) return run();
    const from = performance.now();
    try {
      return run();
    } finally {
      this.#timing[part] = (this.#timing[part] ?? 0) + performance.now() - from;
    }
  }

  #readJson(what) {
    let line;
    try {
      line = this.#timed("core_ms", () => this.#native.readLine());
    } catch (error) {
      if (error instanceof EpisodeError) { this.#end("engine_error"); throw error; }
      this.#fail(`reading ${what}: ${error.message}`, error);
    }
    if (line === null) {
      const message = this.#native.stderr();
      const unsupported = /^Unsupported|Unsupported /.test(message);
      this.#end("engine_error");
      throw new EpisodeError(unsupported ? "unsupported" : "engine_error",
        `native core stopped before ${what}${message ? `: ${message}` : ""}`, { fatal: true });
    }
    try {
      return this.#timed("parse_ms", () => JSON.parse(line));
    } catch (error) {
      return this.#fail(`unparsable ${what}: ${error.message}`, error);
    }
  }

  #fail(message, cause) {
    this.#end("engine_error");
    throw new EpisodeError("engine_error", `native core: ${message}`, { cause });
  }

  // The ego's rebuilt policy row and its progress for this tick. Progress is the distance the core moved the ego (applied speed x
  // dt), as the JS backend does on the exit tick.
  // `gained`: metres gained along the route, where speed says nothing about it (a car on its own wheels).
  #refreshEgo(previous, frame = this.#latest ?? this.#frames0, exited = false, gained = null) {
    const agent = frame?.observation.agents.find(row => row.id === this.#egoId) ?? null;
    let progress = 0;
    if (exited) progress = (frame.applied_actions?.[this.#egoId]?.speed_mps ?? 0) * this.#dt;
    else if (agent && previous) progress = gained ?? Math.hypot(...agent.velocity_mps) * this.#dt;
    this.#progress += progress;
    this.#progressByTick[this.#worldTick % this.#progressByTick.length] = this.#progress;
    if (!agent || exited) {
      this.#egoRow = this.#policyInput = null;
      return progress;
    }
    const all = (this.#map ?? this.#build.scenario.map).lane_change_zones ?? [];
    const zones = all.filter(zone => zone.source_lane_id === agent.lane_id &&
      !(Number.isFinite(agent.s_m) && agent.s_m > zone.source_s_m[1]));
    // A zone that started on an earlier piece is still open here, unless a zone of this lane makes the same change (as the core
    // lists them, world/lane_change.cpp policy_zones). Its stations are given in those of where the car is.
    const own = zones.length, here = segmentKey(agent);
    for (const zone of all) {
      const start = this.#runs.get(zone.id)?.get(here);
      if (start === undefined || start + agent.s_m > zone.source_s_m[1] ||
        zones.slice(0, own).some(mine => zone.target_then.includes(mine.target_lane_id))) continue;
      zones.push({ ...zone, source_s_m: zone.source_s_m.map(s => s - start) });
    }
    this.#egoRow = { agent_id: this.#egoId, type: agent.type, destination_lane_id: this.#build.ego.route?.end_lane_id ?? null,
      route_lane_ids: [...this.#routeIds], route_s_m: this.#progress, remaining_route_m: null,
      cruise_speed_mps: this.#egoCruiseMps,
      lane_change_options: zones.map(zone => ({ zone_id: zone.id, target_lane_id: zone.target_lane_id, source_s_m: [...zone.source_s_m] })) };
    this.#policyInput = { vehicles: [this.#egoRow] };
    return progress;
  }

  #blocked() {
    const since = this.#tracker.spawnTick;
    if (since === null || this.#worldTick - since < this.#blockedTicks) return false;
    const before = this.#progressByTick[(this.#worldTick - this.#blockedTicks) % this.#progressByTick.length];
    return this.#progress - before < EGO_BLOCKED_MIN_PROGRESS_M;
  }

  #observe() { return this.#timed("observe_ms", () => this.#observation()); }

  #observation() {
    const frame = this.#latest ?? this.#frames0;
    const observation = buildObservation({ frame, policyInput: this.#policyInput, egoId: this.#egoId,
      radiusM: this.#radiusM, maxObjects: this.#maxObjects });
    const told = this.#inform ? this.#inform(observation, frame, this.#driven) : observation;
    if (this.#driven && told.route) told.route.waiting_for = waitingFor(this.#driven.wait, told.objects, this.#build.place?.groundTruth);
    // Which of the listed lane changes the core would take now, in its own words (world/driven_report.h). One it does not
    // name is not open to the car here.
    if (this.#driven && told.route?.lane_change_options) {
      for (const option of told.route.lane_change_options) {
        const offer = (this.#driven.lane_change_offers ?? []).find(row => row.zone_id === option.zone_id);
        option.accepted = offer?.accepted ?? false;
        // Not named: not open to the car here. Short of its first station (the listed zones are of the car's own lane) the core
        // has not looked yet (the frame the car comes in on) and would answer that the window is not reached: the reply's word.
        if (!option.accepted) {
          option.refusal = offer?.reason ?? (told.ego?.s_m < option.source_s_m[0] ? "outside_maneuver_window" : "unavailable_zone");
        }
      }
    }
    if (this.#offRoad && told.ego) {
      const { now_m, distance_m, duration_s } = this.#offRoad;
      told.ego.steer_rad = this.#driven?.steer_rad ?? 0;
      told.ego.on_route = this.#driven?.on_route ?? true;
      told.ego.off_road = { beyond_edge_m: now_m, distance_m, duration_s };
    }
    return told;
  }

  #end(reason) {
    this.#ended = true;
    this.#endReason = reason;
    this.#native?.close();
  }
}
