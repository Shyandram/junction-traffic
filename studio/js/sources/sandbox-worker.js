// Runs the sandbox engine off the UI thread. The simulation advances on its own clock (real time × rate,
// or as fast as possible); the display receives only the latest state at its own cadence, packed into
// typed arrays. When the machine cannot keep up, the simulation keeps its own pace and the view simply
// skips intermediate frames. Compact recordings allow reviewing any recorded moment without rewinding
// the simulation state.
import { DT, SandboxWorld } from "../../sandbox/engine.js";
import { LYING_BOUNDS } from "../../sandbox/rider.js";
import { SCENARIOS, sceneScenario, settingsFor } from "../../sandbox/scenarios.js";

// x y z yaw length width height pitch roll speed lateral flags+maneuver damage (keep in sync with sandbox.js)
const FIELDS = 13;
const MANEUVERS = ["", "swerve", "filter", "pass_oncoming", "yield_oncoming", "pull_over", "return"];
// Same table in sandbox.js. Unknown reasons pack as 0 (the waiting flag still carries that the agent waits).
const WAITS = ["", "signal", "queue", "yield", "box", "stop_sign", "crosswalk", "meeting", "blocked", "oncoming", "pedestrian",
  "single_lane_control", "police"]; // 11, 12: held by a flagger or an officer (G19); 4 bits, so at most 16 codes
// Crash rider state, packed above the wait reason: 1 = motorcycle whose rider came off, 2 = separated rider
// lying on the road (same table in sandbox.js).
const riderCode = agent => agent.rider_separated ? 1 : agent.source_vehicle_id && agent.body_bounds_m ? 2 : 0;
const DAMAGE_STEP = 0.05; // m of crush per unit, 4 bits per zone (front, rear, left, right), bit 16 = disabled
const ZONES = ["front", "rear", "left", "right"];

function packDamage(damage) {
  if (!damage) return 0;
  let value = 0;
  ZONES.forEach((zone, index) => {
    const metres = damage.crush_m?.[zone] ?? 0;
    value += Math.min(15, Math.round(metres / DAMAGE_STEP)) * 16 ** index;
  });
  return value + (damage.disabled ? 65536 : 0);
}

function unpackDamage(value) {
  if (!value) return null;
  const damage = { disabled: value >= 65536 };
  ZONES.forEach((zone, index) => { damage[zone] = (Math.floor(value / 16 ** index) % 16) * DAMAGE_STEP; });
  return damage;
}

// Skid marks are sent incrementally: strokes started or extended since the last frame posted.
let skidSentAt = -Infinity;
let skidVersionSent = -1;
function skidUpdates() {
  const skids = world.skidMarks?.();
  if (!skids || skids.version === skidVersionSent) return null;
  skidVersionSent = skids.version;
  const updates = [];
  for (const stroke of skids.marks) {
    if (stroke.time >= skidSentAt && stroke.points.length >= 2) {
      updates.push({ id: stroke.id, points: stroke.points.slice(), width: stroke.width, time: stroke.time });
    }
  }
  skidSentAt = world.time;
  return updates;
}

let world = null;
let scene = null;
let playing = false;
let rate = 1;            // number, or "max"
let displayInterval = 33; // ms between frames sent to the UI
let recordEvery = 2;     // record one compact frame every N steps
let recordBudget = 256 * 1024 * 1024;
let recordBytes = 0;
let recording = [];      // { tick, time, packed, ids, types, signals }
let reviewTime = null;   // when set, the view shows recordings instead of the live head
let pendingEvents = [];
let exportEvents = [];
let debt = 0;
let lastLoop = 0;
let lastPost = 0;
let runUntil = null;
let selectedId = null;
let perf = { stepMs: 0, achieved: 0, behind: false, steps: 0 };
let simAdvanced = 0;
let rateWindow = { wall: performance.now(), sim: 0 };
let loopScheduled = false;
const channel = new MessageChannel();
channel.port1.onmessage = () => { loopScheduled = false; loop(); };

function schedule() {
  if (loopScheduled) return;
  loopScheduled = true;
  channel.port2.postMessage(0);
}

function observation() {
  if (typeof world.currentObservation === "function") return world.currentObservation();
  return world.frames.at(-1)?.observation ?? null;
}

const NO_PASSENGERS = [];

function variantArrays(entry) {
  const { variants, variantFallbacks, riderVariants, passengerVariants } = entry;
  return { variants, variantFallbacks, riderVariants, passengerVariants };
}

function pack(observed) {
  const agents = observed?.agents ?? [];
  const packed = new Float32Array(agents.length * FIELDS);
  const ids = new Array(agents.length);
  const types = new Array(agents.length);
  // Library variant ids and flags per agent (snapshot keys variant, variant_fallback, rider_variant, passenger_variants): strings
  // and id lists do not fit the packed floats, so they travel as parallel arrays like ids and types. Class mode has nothing
  // to send, so the four arrays stay null (allocated at the first agent that carries variant data); readers use `?.[i] ?? null`.
  let variants = null, variantFallbacks = null, riderVariants = null, passengerVariants = null;
  for (let i = 0; i < agents.length; i++) {
    const agent = agents[i];
    const o = i * FIELDS;
    const position = agent.position_m ?? [0, 0, 0];
    const velocity = agent.velocity_mps ?? [0, 0, 0];
    packed[o] = position[0];
    packed[o + 1] = position[1];
    packed[o + 2] = position[2] ?? 0;
    packed[o + 3] = agent.yaw_rad ?? 0;
    packed[o + 4] = agent.length_m ?? 4.5;
    packed[o + 5] = agent.width_m ?? 1.8;
    packed[o + 6] = agent.height_m ?? 0;
    packed[o + 7] = agent.pitch_rad ?? 0;
    packed[o + 8] = agent.roll_rad ?? 0;
    packed[o + 9] = Number.isFinite(agent.speed_mps) ? agent.speed_mps : Math.hypot(velocity[0] ?? 0, velocity[1] ?? 0);
    packed[o + 10] = agent.lateral_offset_m ?? 0;
    let flags = 0;
    if (agent.brake) flags |= 1;
    if (agent.behavior === "collided" || agent.contact) flags |= 2;
    if (agent.distracted) flags |= 4;
    if (agent.aggressive) flags |= 8;
    if (agent.roadside_stop_kind) flags |= 16;
    const target = agent.maneuver?.target_offset_m;
    if (Number.isFinite(target) && agent.maneuver.type !== "return" && Math.abs(target - (agent.lateral_offset_m ?? 0)) > 0.2) {
      flags |= target > (agent.lateral_offset_m ?? 0) ? 32 : 64;
    }
    if ((agent.wait_reason ?? null) !== null) flags |= 128;
    const maneuver = Math.max(0, MANEUVERS.indexOf(agent.maneuver?.type ?? ""));
    // Wait reason code above the maneuver (float32 holds integers exactly up to 2^24).
    const wait = Math.max(0, WAITS.indexOf(agent.wait_reason ?? ""));
    packed[o + 11] = flags + maneuver * 256 + wait * 256 * 16 + riderCode(agent) * 65536;
    packed[o + 12] = packDamage(agent.damage);
    ids[i] = agent.id;
    types[i] = agent.type;
    const variant = agent.variant ?? null, rider = agent.rider_variant ?? null, passengers = agent.passenger_variants;
    if (variant === null && rider === null && !passengers?.length) continue;
    if (!variants) {
      variants = new Array(agents.length).fill(null);
      variantFallbacks = new Array(agents.length).fill(null);
      riderVariants = new Array(agents.length).fill(null);
      passengerVariants = new Array(agents.length).fill(NO_PASSENGERS); // one shared empty list, not one per agent
    }
    variants[i] = variant;
    variantFallbacks[i] = agent.variant_fallback ?? null;
    riderVariants[i] = rider;
    passengerVariants[i] = passengers?.length ? passengers : NO_PASSENGERS;
  }
  return { packed, ids, types, variants, variantFallbacks, riderVariants, passengerVariants, extras: riderExtras(agents) };
}

// Crash-rider details that do not fit the packed fields (outcome, source vehicle, rider behaviour), keyed by
// agent id. Only agents involved in a rider outcome appear, so this stays small.
function riderExtras(agents) {
  let extras = null;
  for (const agent of agents) {
    if (!agent.rider_outcome) continue;
    (extras ??= {})[agent.id] = { rider_outcome: agent.rider_outcome,
      ...(agent.source_vehicle_id ? { source_vehicle_id: agent.source_vehicle_id, rider_role: agent.rider_role, behavior: agent.behavior } : {}) };
  }
  return extras;
}

function signalsOf(observed) {
  return observed?.signals ?? {};
}

// Rough size of one recorded frame: the packed floats plus, per agent, its id and the pointers of the variant arrays.
function entryBytes(entry) {
  return entry.packed.byteLength + entry.ids.length * (24 + (entry.variants ? 4 * 8 : 0));
}

function record(observed) {
  const { extras, ...arrays } = pack(observed);
  const entry = { tick: world.tick, time: world.time, ...arrays, extras, signals: signalsOf(observed),
    closed: observed?.closed_lane_ids ?? [], directors: observed?.directors ?? null };
  recording.push(entry);
  recordBytes += entryBytes(entry);
  while (recordBytes > recordBudget && recording.length > 2) recordBytes -= entryBytes(recording.shift());
}

function positionFor(ids) {
  for (const id of ids ?? []) {
    const agent = world.agents?.get(id) ?? world.pedestrians?.get(id);
    if (agent && Number.isFinite(agent.x)) return [agent.x, agent.y, agent.z ?? 0];
  }
  return null;
}

function stepOnce() {
  const started = performance.now();
  const frame = typeof world.currentObservation === "function" ? world.step({ observe: false }) : world.step();
  perf.stepMs = perf.stepMs * 0.95 + (performance.now() - started) * 0.05;
  perf.steps++;
  simAdvanced += DT;
  let directorsChanged = false;
  for (const event of frame.events ?? []) {
    if (event.type === "spawn" || event.type === "despawn") continue;
    if (event.type === "director_placed" || event.type === "director_removed") directorsChanged = true;
    if (!event.position_m) {
      const ids = event.agent_ids ?? (event.agent_id ? [event.agent_id] : []);
      const position = positionFor(ids);
      if (position) event.position_m = position;
    }
    event.time = world.time;
    pendingEvents.push(event);
    exportEvents.push(event);
  }
  if (exportEvents.length > 60000) exportEvents.splice(0, 10000);
  if (pendingEvents.length > 4000) pendingEvents.splice(0, pendingEvents.length - 4000);
  if (world.tick % recordEvery === 0) record(observation());
  // The toolbar's obstruction markers and director list follow the world (spec §4.4): a static object or wreck
  // added or gone (obstructionVersion, directors.js), or a director placed or retired (R16 retirement comes later
  // than the obstruction change).
  const version = world.directors?.obstructionVersion ?? 0;
  if (version !== lastObstructionVersion || directorsChanged) postRules();
}

function reviewEntry(time) {
  let low = 0;
  let high = recording.length - 1;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (recording[mid].time <= time) low = mid;
    else high = mid - 1;
  }
  return recording[low];
}

function post(force = false) {
  const now = performance.now();
  if (!force && now - lastPost < displayInterval) return;
  lastPost = now;
  const wall = (now - rateWindow.wall) / 1000;
  if (wall > 0.5) {
    perf.achieved = (simAdvanced - rateWindow.sim) / wall;
    rateWindow = { wall: now, sim: simAdvanced };
  }
  let message;
  if (reviewTime !== null && recording.length) {
    const entry = reviewEntry(reviewTime);
    message = { type: "frame", review: true, tick: entry.tick, time: entry.time, packed: entry.packed.slice(), ids: entry.ids,
      types: entry.types, ...variantArrays(entry), extras: entry.extras, signals: entry.signals, closed: entry.closed,
      directors: entry.directors ?? null };
  } else {
    const observed = observation();
    const { packed, ids, types, variants, variantFallbacks, riderVariants, passengerVariants, extras } = pack(observed);
    const selected = selectedId ? observed?.agents?.find(agent => agent.id === selectedId) ?? null : null;
    message = { type: "frame", review: false, tick: world.tick, time: world.time, packed, ids, types, variants, variantFallbacks, riderVariants, passengerVariants, extras, signals: signalsOf(observed),
      closed: observed?.closed_lane_ids ?? [], weather: observed?.weather ?? null, selected, directors: observed?.directors ?? null };
  }
  message.fields = FIELDS;
  message.events = pendingEvents;
  pendingEvents = [];
  const skids = skidUpdates();
  if (skids) message.skids = skids;
  message.metrics = world.metrics?.() ?? null;
  if (wantLaneStats && reviewTime === null && now - laneStatsAt > 900) {
    laneStatsAt = now;
    message.laneStats = world.laneStats();
  }
  message.perf = { ...perf, rate, playing, simTime: world.time, recordedFrom: recording[0]?.time ?? 0,
    recordedTo: recording.at(-1)?.time ?? 0, recordFrames: recording.length, recordMB: recordBytes / 1048576,
    runUntil };
  postMessage(message, [message.packed.buffer]);
}

function loop() {
  if (!world) return;
  const now = performance.now();
  const wallDt = Math.min(0.25, (now - (lastLoop || now)) / 1000);
  lastLoop = now;
  if (playing) {
    if (reviewTime !== null) {
      // Review playback through the recording; join the live head when reaching it.
      reviewTime += wallDt * (rate === "max" ? 8 : rate);
      if (reviewTime >= (recording.at(-1)?.time ?? 0)) reviewTime = null;
    } else {
      const fast = rate === "max" || runUntil !== null;
      const budget = fast ? 40 : 24; // ms of simulation per slice, keeps the worker responsive
      const started = performance.now();
      if (!fast) debt += wallDt * rate;
      let steps = 0;
      while (performance.now() - started < budget) {
        if (!fast && debt < DT) break;
        if (runUntil !== null && world.time >= runUntil) {
          runUntil = null;
          playing = false;
          break;
        }
        stepOnce();
        steps++;
        if (!fast) debt -= DT;
      }
      // Cannot keep up: drop the backlog instead of spiralling; the simulation runs at its achievable pace.
      perf.behind = !fast && debt > 0.25;
      if (perf.behind) debt = 0.05;
      void steps;
    }
  }
  post(!playing);
  if (playing) schedule();
  else setTimeout(() => { if (!playing) post(true); }, 250);
}

// Engine-internal construction options (engine.js SandboxWorld constructor). Police at a junction is built but not
// released (Task 12 ruling), so worlds are built without allowPolice and a police entry in a "create" or "rules"
// message is rejected ("police_disabled"). This object is exported for node tests that load the worker as a module;
// a page reaches the module worker only by postMessage, and no message type writes it.
export const internal = { allowPolice: false };

function create(message) {
  const definition = message.scenarioId === "scene" ? sceneScenario(message.scene) : SCENARIOS.find(item => item.id === message.scenarioId);
  if (!definition) throw new Error(`未知的情境 ${message.scenarioId}`);
  const settings = { ...settingsFor(definition, message.settings ?? {}), maxFrames: 0 };
  // useEnvLegacy false (G27 1b R1, R6): the worker follows settings.behaviourLegacy only (absent means "off").
  world = new SandboxWorld(definition, settings, { allowPolice: internal.allowPolice === true, useEnvLegacy: false });
  scene = world.scene;
  recording = [];
  recordBytes = 0;
  reviewTime = null;
  pendingEvents = [];
  exportEvents = [];
  debt = 0;
  runUntil = null;
  perf = { stepMs: 0, achieved: 0, behind: false, steps: 0 };
  simAdvanced = 0;
  rateWindow = { wall: performance.now(), sim: 0 };
  skidSentAt = -Infinity;
  skidVersionSent = -1;
  lastObstructionVersion = world.directors?.obstructionVersion ?? 0;
  record(observation());
  postMessage({ type: "scene", scene, scenarioId: definition.id, settings });
  postRules();
  post(true);
}

let wantLaneStats = false;
let laneStatsAt = 0;
let lastObstructionVersion = 0;
function postRules() {
  lastObstructionVersion = world.directors?.obstructionVersion ?? 0;
  postMessage({ type: "rules", info: world.rules.describe() });
}

self.onmessage = event => {
  const message = event.data;
  try {
    switch (message.type) {
      case "create":
        playing = false;
        create(message);
        break;
      case "play":
        playing = true;
        lastLoop = performance.now();
        schedule();
        break;
      case "pause":
        playing = false;
        runUntil = null;
        post(true);
        break;
      case "rate":
        rate = message.rate;
        debt = 0;
        break;
      case "display":
        displayInterval = Math.max(16, message.interval ?? 33);
        break;
      case "record":
        if (Number.isFinite(message.every)) recordEvery = Math.max(1, Math.round(message.every));
        if (Number.isFinite(message.budgetMB)) recordBudget = message.budgetMB * 1048576;
        break;
      case "step": {
        playing = false;
        reviewTime = null;
        for (let i = 0; i < (message.count ?? 1); i++) stepOnce();
        post(true);
        break;
      }
      case "run":
        reviewTime = null;
        runUntil = world.time + Math.max(0, message.seconds ?? 60);
        playing = true;
        lastLoop = performance.now();
        schedule();
        break;
      case "seek":
        if (!recording.length) break;
        reviewTime = message.time >= recording.at(-1).time - 1e-6 ? null : Math.max(recording[0].time, message.time);
        post(true);
        break;
      case "live":
        reviewTime = null;
        post(true);
        break;
      case "select":
        selectedId = message.id ?? null;
        post(true);
        break;
      case "export":
        postMessage({ type: "export", text: exportJsonl() });
        break;
      // Toolbar edits apply to the running world (no restart); the recording keeps what happened before.
      case "rules":
        reviewTime = null;
        if (message.replace) world.rules.replace(message.rules);
        else world.rules.apply(message.patch);
        postRules();
        post(true);
        break;
      case "clearTraffic":
        reviewTime = null;
        world.clearTraffic();
        post(true);
        break;
      case "liveSettings":
        world.setLive(message.settings);
        post(true);
        break;
      case "laneStats":
        wantLaneStats = !!message.on;
        laneStatsAt = 0;
        break;
      default:
        break;
    }
  } catch (error) {
    postMessage({ type: "error", message: error.message, stack: error.stack });
  }
};

// Protocol-1 JSONL from the compact recording (positions, pose, dimensions, speed and maneuver state).
function exportJsonl() {
  const lines = [JSON.stringify(scene)];
  let cursor = 0;
  while (cursor < exportEvents.length && exportEvents[cursor].tick < (recording[0]?.tick ?? 0)) cursor++;
  for (const entry of recording) {
    const agents = [];
    for (let i = 0; i < entry.ids.length; i++) {
      const o = i * FIELDS;
      const p = entry.packed;
      const flags = p[o + 11] % 256;
      const maneuver = MANEUVERS[Math.floor(p[o + 11] / 256) % 16] || null;
      const waitReason = WAITS[Math.floor(p[o + 11] / 4096) % 16] || null;
      const rider = Math.floor(p[o + 11] / 65536);
      const damage = unpackDamage(p[o + 12]);
      agents.push({ id: entry.ids[i], type: entry.types[i], variant: entry.variants?.[i] ?? null, variant_fallback: entry.variantFallbacks?.[i] ?? null, rider_variant: entry.riderVariants?.[i] ?? null,
        passenger_variants: entry.passengerVariants?.[i] ?? [], valid: true, position_m: [p[o], p[o + 1], p[o + 2]], yaw_rad: p[o + 3],
        length_m: p[o + 4], width_m: p[o + 5], ...(p[o + 6] ? { height_m: p[o + 6] } : {}),
        velocity_mps: [Math.cos(p[o + 3]) * p[o + 9], Math.sin(p[o + 3]) * p[o + 9], 0], lateral_offset_m: p[o + 10],
        ...(flags & 2 ? { behavior: "collided" } : {}), ...(maneuver ? { maneuver: { type: maneuver } } : {}), ...(waitReason ? { wait_reason: waitReason } : {}), ...(flags & 1 ? { brake: true } : {}),
        ...(damage ? { damage: { crush_m: { front: damage.front, rear: damage.rear, left: damage.left, right: damage.right }, disabled: damage.disabled } } : {}),
        ...(p[o + 7] ? { pitch_rad: p[o + 7] } : {}), ...(p[o + 8] ? { roll_rad: p[o + 8] } : {}),
        ...(rider === 1 ? { rider_separated: true } : {}), ...(rider === 2 ? { body_bounds_m: LYING_BOUNDS } : {}),
        ...(entry.extras?.[entry.ids[i]] ?? {}) });
    }
    const events = [];
    while (cursor < exportEvents.length && exportEvents[cursor].tick <= entry.tick) {
      const { time, ...event } = exportEvents[cursor++];
      void time;
      events.push(event);
    }
    const observation = { tick: entry.tick, time_ns: Math.round(entry.time * 1e9), signals: entry.signals, agents, pending: [], closed_lane_ids: entry.closed };
    if (entry.directors) observation.directors = entry.directors; // only with directors (spec §4.5): other exports unchanged
    lines.push(JSON.stringify({ type: "frame", observation, events, done: false }));
  }
  return lines.join("\n") + "\n";
}
