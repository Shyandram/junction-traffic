import { createHash } from "node:crypto";

import { parseLaneChangeRequests, parseSpeedCaps } from "./corridor-boundary.mjs";
import { CHUNK_INDEX_LIMIT, CHUNK_VERSION, generateCorridorChunk, stitchCorridorChunks } from "./corridor-chunks.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createWaveDemand, demandSourceSection, egoOverrunCheck, egoWindowCheck, followInletHold, routeLaneLengths, unloadPolicy,
  wavesThrough, windowMargins } from "./exploration-ego.mjs";
import { createMeso, inspectSavedGrowth, openExplorationCheckpoint, restoreMeso, restoreMesoForWindow, sealExplorationCheckpoint,
  verifySavedTrips } from "./exploration-checkpoint.mjs";
import { MESO_SPEED_MPS, repartitionWindow, selectWindow, windowScenario } from "./exploration-window.mjs";
import { addCorridorMerge } from "./merge-corridor-map.mjs";
import { isRecord, requireValid } from "./road-map.mjs";
import { fdSha256, toTicks } from "./section-fd.mjs";
import { sceneMessage } from "./world-stream.mjs";

const STEP_NS = 100_000_000;
const INLET_PENDING_LIMIT = 4;
const stepSeconds = STEP_NS / 1e9;
const seconds = ticks => ticks * stepSeconds;
const INITIAL_CHUNK_LIMIT = 31;
export const EXTENSION_CHUNK_LIMIT = 256;
export const MAX_EXTENSION_CHUNKS = 16;

export class InvalidExplorationAction extends Error {}

// R6, C-152 (待簽核): thrown at step start, before any meso or micro call, so the tick and the world are unchanged. The
// port maps it to engine_error.
export class EgoWindowOverrun extends Error {
  constructor(tick, front_margin_m, exit_margin_m) {
    super(`The ego's front is ${exit_margin_m.toFixed(3)} m from the microscopic window exit at tick ${tick}; the next step could hand it ` +
      "to meso, which ego mode never does (spec §7.1, C-152)");
    this.name = "EgoWindowOverrun";
    Object.assign(this, { tick, front_margin_m });
  }
}

// R13 needs v_f > C/k_j: at or below it w = C/(k_j − C/v_f) is negative or infinite, and just above it holes return
// near-instantly (FIFO in disguise). Ruling (Tasks 15+16): fail by name before any measured speed is used.
export class InvalidMesoSpeed extends Error {
  constructor(section_id, speed_mps, limit_mps) {
    super(`Meso speed ${speed_mps} m/s must exceed C/k_j = ${limit_mps} m/s on section ${section_id} (R13: w = C/(k_j − C/v_f))`);
    this.name = "InvalidMesoSpeed";
    Object.assign(this, { section_id, speed_mps, limit_mps });
  }
}

function requireAction(valid, message) {
  if (!valid) throw new InvalidExplorationAction(message);
}

// AV P2 Task 9: the keys the ego-mode hybrid forwards unchanged to its inner micro world (D1a, D1b). The physics sub-keys are
// the obstacle-style ones the migrating micro world accepts (ruling T0-R4, research/corridor-world.mjs).
const PASS_THROUGH_KEYS = Object.freeze(["speed_caps", "lane_change_requests", "physics"]);
const PHYSICS_KEYS = Object.freeze(["disabled", "moving", "objects", "cleared", "cleared_objects"]);
// Trip IDs (wave and ramp demand); the ego's ID lies outside them (resolveEgo).
const TRIP_ID = /^(trip|ramp)-/;

// Parse errors from the shared row parsers become action errors, so they are thrown before any state changes.
function parsedRows(parse) {
  try {
    return parse();
  } catch (error) {
    throw new InvalidExplorationAction(error.message);
  }
}

// AV P2 Task 9 (D1b): a physics-driven ego reports a pose but no lane-local s_m. It is placed at the nearest point of the
// window's main lanes (3D, centreline arc length as in the lane's length_m); on a tie the later lane wins, so a pose at a
// seam is at s 0 of the next lane, as the core reports a vehicle there.
function nearestStation(lanes, position) {
  let best = null;
  for (const lane of lanes) {
    const points = lane.centerline_m;
    let offset = 0;
    for (let at = 1; at < points.length; at++) {
      const from = points[at - 1];
      const delta = points[at].map((value, axis) => value - from[axis]);
      const squared = delta.reduce((sum, value) => sum + value * value, 0);
      const along = squared ? delta.reduce((sum, value, axis) => sum + value * (position[axis] - from[axis]), 0) / squared : 0;
      const t = Math.min(1, Math.max(0, along));
      const distance = Math.hypot(...from.map((value, axis) => value + t * delta[axis] - position[axis]));
      if (!best || distance <= best.distance) best = { lane_id: lane.id, s_m: offset + t * Math.sqrt(squared), distance };
      offset += Math.sqrt(squared);
    }
  }
  return best;
}

// The synthetic exploration FD (spec §3.1): 8 m per vehicle of storage, 13 m/s nominal speed, 1.5 s release headway
// (1.9 s in tunnels). These are the synthetic experiment's settings (docs/exploration-corridor.md:5).
const JAM_SPACING_M = 8;
const FIFO_MESO = Object.freeze({ model: "fifo", holes: false, speedMps: MESO_SPEED_MPS });
const SYNTHETIC_FD_SOURCE = "synthetic-exploration (docs/exploration-corridor.md:5)";

function mesoSection({ id, length_m, road_class, successor_id }, meso = FIFO_MESO) {
  if (meso.model === "fifo") {
    return { id, successor_id: successor_id ?? null, storage: Math.max(1, Math.floor(length_m / JAM_SPACING_M)),
      travel_ticks: Math.ceil(length_m / (MESO_SPEED_MPS * stepSeconds)),
      headway_ticks: road_class === "tunnel" ? 19 : 15 };
  }
  const headway_ticks = road_class === "tunnel" ? 19 : 15;
  // R13 (spec §3.1 [derived]): triangular FD with k_j = 1/8 veh/m, C = 1/headway and v_f = the meso speed, so the
  // backward wave is w = C / (k_j − C/v_f), about 9.04 m/s at 13 m/s and 1.5 s.
  const v_f_mps = meso.speedMps;
  const k_j_veh_per_m_lane = 1 / JAM_SPACING_M;
  const capacity_veh_per_s_lane = 1 / (headway_ticks * stepSeconds);
  const limit_mps = capacity_veh_per_s_lane / k_j_veh_per_m_lane;
  if (!(v_f_mps > limit_mps)) throw new InvalidMesoSpeed(id, v_f_mps, limit_mps);
  const w_mps = capacity_veh_per_s_lane / (k_j_veh_per_m_lane - capacity_veh_per_s_lane / v_f_mps);
  return { id, successor_id: successor_id ?? null, storage: Math.max(1, Math.floor(length_m / JAM_SPACING_M)),
    travel_ticks: toTicks(length_m / v_f_mps, stepSeconds), headway_ticks,
    hole_ticks: meso.holes ? toTicks(length_m / w_mps, stepSeconds) : null,
    fd_sha256: fdSha256({ v_f_mps, w_mps, k_j_veh_per_m_lane, capacity_veh_per_s_lane, source: SYNTHETIC_FD_SOURCE }) };
}

function buildLayout(chunks, map, mergeIndex, meso = FIFO_MESO) {
  const mergeChunk = chunks.find(chunk => chunk.index === mergeIndex);
  const generated = mergeChunk && addCorridorMerge(map, mergeChunk);
  const merge = generated && { index: mergeIndex, ...generated.merge };
  const sections = [];
  const sectionInfo = new Map();
  const realMap = generated ? { ...generated.map, merge_zones: [generated.merge] } : map;
  const startById = new Map(realMap.lanes.map(lane => [lane.id, lane.centerline_m[0][0]]));
  for (const [ordinal, chunk] of chunks.entries()) {
    const descriptors = chunk === mergeChunk ? generated.lanes : [{ id: chunk.main.entry_lane_id,
      length_m: chunk.main.length_m, road_class: chunk.main.road_class, successor_id: chunks[ordinal + 1]?.main.entry_lane_id }];
    for (const lane of descriptors) {
      sections.push(mesoSection(lane, meso));
      sectionInfo.set(lane.id, { ordinal, length_m: lane.length_m, x_m: startById.get(lane.id) });
    }
  }
  return { map: realMap, merge, sections, sectionInfo };
}

function asArrival(trip, route, tick) {
  return { id: trip.id, type: trip.type, tick, start_lane_id: route.start, end_lane_id: route.end, desired_mps: trip.desired_mps,
    ...(tick === trip.request_tick ? {} : { original_request_tick: trip.request_tick }) };
}

function windowFits(start, from, chunks, count) {
  return Number.isSafeInteger(start) && start > from && start + count < from + chunks;
}

function validExtensionSize(count) {
  return Number.isSafeInteger(count) && count >= 1 && count <= MAX_EXTENSION_CHUNKS;
}

function extendedSizeFits(from, count) {
  return count <= EXTENSION_CHUNK_LIMIT && from + count - 1 <= CHUNK_INDEX_LIMIT;
}

function extensionPlan(entries, from, chunks) {
  requireValid(Array.isArray(entries), "Expected a list of corridor extensions");
  let total = chunks;
  let previous = -1;
  const extensions = [...entries].map(row => {
    requireValid(isRecord(row) && Number.isSafeInteger(row.tick) && row.tick > previous && validExtensionSize(row.chunks),
      "Invalid corridor extension tick or size");
    total += row.chunks;
    requireValid(extendedSizeFits(from, total), "Corridor extension exceeds the loaded chunk or index limit");
    previous = row.tick;
    return { tick: row.tick, chunks: row.chunks };
  });
  const durationTicks = 12_000 + Math.max(0, total - 11) * 400;
  requireValid(previous < durationTicks, "Corridor extension must occur before the end of the run");
  return { extensions, durationTicks };
}

// AV port P2 ego mode (plan R1–R3, R10). entryTick, routeChunks and timeLimitTicks have no default.
const EGO_DEFAULTS = Object.freeze({ id: "ego", entryTick: undefined, entryChunk: 0, routeChunks: undefined, desiredMps: 13,
  behindChunks: 1, aheadChunks: 2, upstreamChunks: 2, mesoAheadChunks: 2, extendBatch: 4, timeLimitTicks: undefined,
  radiusM: 100, followWindow: true, unload: true, preload: false, detectorEvery: 5, binTicks: 3000 });
// C-154 off (ruling P2-T5c, the Task 8 contrast record only): inletHold: false is kept in the resolved options only when
// given, so the default trial, its manifest and its frames are unchanged.
const EGO_CONTRAST_OPTIONS = Object.freeze(["inletHold"]);
const positiveInteger = value => Number.isSafeInteger(value) && value >= 1;

function resolveEgo(options) {
  const { ego: input } = options;
  requireAction(isRecord(input), "Expected an ego option record");
  const unknown = Object.keys(input).filter(key => !Object.hasOwn(EGO_DEFAULTS, key) && !EGO_CONTRAST_OPTIONS.includes(key));
  requireAction(!unknown.length, `Unknown ego options: ${unknown.join(", ")}`);
  // R1: ego mode derives its own layout and rejects the scheduled and merge options by name.
  for (const key of ["from", "chunks", "microFrom", "microChunks"]) {
    requireAction(options[key] === undefined, `Ego mode derives ${key} from the ego options`);
  }
  requireAction(options.windowMoves === undefined || (Array.isArray(options.windowMoves) && !options.windowMoves.length),
    "Ego mode rejects scheduled windowMoves (the window follows the ego)");
  requireAction(options.extensions === undefined || (Array.isArray(options.extensions) && !options.extensions.length),
    "Ego mode rejects scheduled extensions");
  requireAction(options.allowExtension === undefined || options.allowExtension === false,
    "Ego mode rejects allowExtension (extension ahead is automatic)");
  requireAction(options.mergeIndex === undefined, "Ego mode rejects mergeIndex");
  requireAction(options.mesoModel === undefined || options.mesoModel === "fifo", "Ego mode rejects mesoModel other than fifo (LTM with an ego is deferred)");
  const ego = Object.fromEntries(Object.entries(EGO_DEFAULTS).map(([key, value]) => [key, input[key] ?? value]));
  for (const key of ["entryTick", "routeChunks", "timeLimitTicks"]) requireAction(ego[key] !== undefined, `Ego option ${key} has no default`);
  requireAction(typeof ego.id === "string" && ego.id.length > 0 && !/^(trip|ramp)-/.test(ego.id), "Expected an ego id outside the trip ids");
  requireAction(positiveInteger(ego.timeLimitTicks), "Expected a positive integer ego timeLimitTicks");
  requireAction(positiveInteger(ego.entryTick) && ego.entryTick < ego.timeLimitTicks, "Expected an ego entryTick from 1 to before timeLimitTicks");
  requireAction(positiveInteger(ego.routeChunks), "Expected a positive integer ego routeChunks");
  requireAction(Number.isSafeInteger(ego.entryChunk), "Expected an integer ego entryChunk");
  requireAction(typeof ego.desiredMps === "number" && Number.isFinite(ego.desiredMps) && ego.desiredMps > 0, "Expected a positive ego desiredMps");
  for (const key of ["behindChunks", "aheadChunks", "upstreamChunks", "mesoAheadChunks", "detectorEvery", "binTicks"]) {
    requireAction(positiveInteger(ego[key]), `Expected a positive integer ego ${key}`);
  }
  requireAction(validExtensionSize(ego.extendBatch), `Expected an ego extendBatch from 1 to ${MAX_EXTENSION_CHUNKS}`);
  requireAction(typeof ego.radiusM === "number" && Number.isFinite(ego.radiusM) && ego.radiusM >= 0, "Expected a non-negative ego radiusM");
  for (const key of ["followWindow", "unload", "preload"]) requireAction(typeof ego[key] === "boolean", `Expected a boolean ego ${key}`);
  requireAction(input.inletHold === undefined || typeof input.inletHold === "boolean", "Expected a boolean ego inletHold");
  if (input.inletHold === false) ego.inletHold = false;
  const loadedExtent = () => ego.upstreamChunks + ego.routeChunks + ego.aheadChunks + ego.mesoAheadChunks;
  if (ego.preload && loadedExtent() > INITIAL_CHUNK_LIMIT) ego.mesoAheadChunks = 1;
  // R8: the route must be extendable to its goal; checked here, not at km 99.
  const lastRouteChunk = ego.entryChunk + ego.routeChunks - 1;
  requireAction(lastRouteChunk + ego.aheadChunks + ego.mesoAheadChunks <= CHUNK_INDEX_LIMIT,
    `Ego route end ${lastRouteChunk} + aheadChunks + mesoAheadChunks exceeds CHUNK_INDEX_LIMIT ${CHUNK_INDEX_LIMIT}`);
  // R8: with unloading off every chunk from reset to the cap stays loaded, so the whole extent must fit the loaded limit.
  const extent = loadedExtent();
  requireAction(ego.unload || extent <= EXTENSION_CHUNK_LIMIT, `Ego route with unload: false loads upstreamChunks + routeChunks + ` +
    `aheadChunks + mesoAheadChunks = ${extent} chunks, above EXTENSION_CHUNK_LIMIT ${EXTENSION_CHUNK_LIMIT}`);
  return Object.freeze(ego);
}

function egoLayout(ego) {
  const microChunks = ego.behindChunks + 1 + ego.aheadChunks;
  const chunks = ego.upstreamChunks + (ego.preload ? ego.routeChunks + ego.aheadChunks : microChunks) + ego.mesoAheadChunks;
  return { from: ego.entryChunk - ego.upstreamChunks, chunks,
    microFrom: ego.entryChunk, microChunks };
}

export function createExplorationTrial(input = {}) {
  // An ego: null key is ignored, as before ego mode existed (a JSON null from an adapter means no ego).
  const ego = input.ego == null ? null : resolveEgo(input);
  const { seed = 47, from = -5, chunks = 11, microFrom = from + 3, microChunks = 4,
    closure = true, windowMoves = [], mergeIndex, allowExtension = false, extensions: extensionRows = [],
    mesoModel = "fifo", mesoHoles, mesoSpeedMps } = ego ? { ...input, ...egoLayout(ego), closure: input.closure ?? false } : input;
  requireValid(Number.isSafeInteger(from) && Number.isSafeInteger(chunks) && chunks >= 3 && chunks <= INITIAL_CHUNK_LIMIT &&
    from >= -CHUNK_INDEX_LIMIT && from + chunks - 1 <= CHUNK_INDEX_LIMIT, `Expected 3 to ${INITIAL_CHUNK_LIMIT} valid contiguous corridor chunks`);
  requireValid(Number.isSafeInteger(microFrom) && Number.isSafeInteger(microChunks) && microChunks > 0 &&
    windowFits(microFrom, from, chunks, microChunks), "Microscopic window requires upstream and downstream chunks");
  requireValid(typeof closure === "boolean", "Expected a boolean corridor closure setting");
  requireValid(typeof allowExtension === "boolean", "Expected a boolean corridor extension setting");
  requireValid(mergeIndex === undefined || (Number.isSafeInteger(mergeIndex) && mergeIndex > from && mergeIndex < from + chunks - 1),
    "Merge requires an interior corridor chunk");
  requireValid(mesoModel === "fifo" || mesoModel === "ltm", "Expected meso model fifo or ltm");
  requireValid(mesoModel === "ltm" || (mesoHoles === undefined && mesoSpeedMps === undefined),
    "Meso hole and speed options require mesoModel ltm");
  const meso = mesoModel === "fifo" ? FIFO_MESO : { model: "ltm", holes: mesoHoles ?? true, speedMps: mesoSpeedMps ?? MESO_SPEED_MPS };
  requireValid(typeof meso.holes === "boolean", "Expected a boolean meso holes setting");
  requireValid(typeof meso.speedMps === "number" && Number.isFinite(meso.speedMps) && meso.speedMps > 0, "Expected a positive meso speed");
  const { extensions, durationTicks: plannedTicks } = extensionPlan(extensionRows, from, chunks);
  // R10: an ego run is open-ended, bounded by its time limit.
  const durationTicks = ego ? ego.timeLimitTicks : plannedTicks;
  const extensionEnabled = allowExtension || extensions.length > 0;
  requireValid(Array.isArray(windowMoves), "Expected a list of window moves");
  let previousMove = -1;
  let planIndex = 0;
  let available = chunks;
  const moves = [...windowMoves].map(move => {
    requireValid(isRecord(move) && Number.isSafeInteger(move.tick) && move.tick > previousMove && move.tick < durationTicks,
      "Invalid window move tick");
    while (planIndex < extensions.length && extensions[planIndex].tick <= move.tick) available += extensions[planIndex++].chunks;
    requireValid(windowFits(move.micro_from, from, available, microChunks), "Invalid window move or microscopic window");
    previousMove = move.tick;
    return { tick: move.tick, micro_from: move.micro_from };
  });
  const indexes = Array.from({ length: chunks }, (_, at) => from + at);
  const generated = indexes.map(index => generateCorridorChunk({ seed, index }));
  const { map: baseMap, ordered } = stitchCorridorChunks(generated);
  const layout = buildLayout(ordered, baseMap, mergeIndex, meso);
  const { map, merge, sections } = layout;
  if (ego) {
    // R7 (spec §7.1): the observation radius must stay inside the microscopic window. The chunk span (SPAN_M, 400 m) is
    // read from the chunk ports.
    const span = Math.min(...ordered.map(chunk => chunk.ports.east.position_m[0] - chunk.ports.west.position_m[0]));
    const limit = Math.min(ego.behindChunks, ego.aheadChunks) * span;
    requireAction(ego.radiusM <= limit, `Ego radiusM ${ego.radiusM} m exceeds min(behindChunks, aheadChunks) × the ${span} m chunk ` +
      `span = ${limit} m; the observation radius must stay inside the microscopic window (spec §7.1)`);
  }
  const offset = microFrom - from;
  const micro = ordered.slice(offset, offset + microChunks);
  const above = ordered.slice(offset + microChunks);
  const mainStart = sections[0].id;
  const end = sections.at(-1).id;
  // R11: an ego trial holds only the waves up to one ahead of tick 0; the hybrid generates the rest lazily.
  const demand = createWaveDemand({ seed, fromWave: 0, toWave: ego ? wavesThrough(0, durationTicks) : 8 });
  if (merge) {
    const ramp = merge.approach_lane_ids[1];
    for (let wave = 0; wave < 6; wave++) {
      for (let at = 0; at < 6; at++) {
        const variation = (seed % 19 + wave * 7 + at * 3) % 11;
        const type = (wave + at) % 3 === 0 ? "motorcycle" : "car";
        demand.push({ id: `ramp-${wave}-${at}`, source_lane_id: ramp, type,
          request_tick: 1450 + wave * 580 + at * 16 + variation, desired_mps: (type === "car" ? 9 : 11) + variation / 10 });
      }
    }
    demand.sort((a, b) => a.request_tick - b.request_tick || a.id.localeCompare(b.id, "en"));
  }
  const restrictions = closure ? { lane_id: above[0].main.entry_lane_id, tick: 2500, until_tick: 4650 } : null;
  const generation = { version: CHUNK_VERSION, seed, indexes, micro_indexes: micro.map(chunk => chunk.index),
    closure: restrictions, road_classes: ordered.map(chunk => chunk.main.road_class), ...(moves.length ? { window_moves: moves } : {}),
    ...(extensionEnabled ? { live_extension: true, extensions } : {}),
    ...(merge ? { merge } : {}),
    ...(meso.model === "ltm" ? { meso: { model: "ltm", holes: meso.holes, speed_mps: meso.speedMps } } : {}),
    ...(ego ? { ego: { ...ego } } : {}) };
  const manifest = {
    schema_version: "0.1", scenario_id: `exploration-${seed}-${from}-${chunks}${merge ? `-merge-${mergeIndex}` : ""}${ego ? "-ego" : ""}`,
    site_id: "synthetic-procedural-corridor",
    coordinate_frame: { axes: "ENU", origin: null }, step_ns: STEP_NS,
    duration_ticks: durationTicks, generation,
    source: { dataset: "synthetic", release: CHUNK_VERSION, recording_id: "paired-demand" },
    closed_loop: { model: "lane-following-v1" },
  };
  // An ego trial has no all-micro scenario of its own here (the T2 comparator builds one, plan Task 6).
  const fullScenario = ego ? null : { manifest, map, arrivals: demand.map(trip => asArrival(trip, { start: trip.source_lane_id ?? mainStart, end }, trip.request_tick)),
    closures: restrictions ? [restrictions] : [] };
  const options = { seed, from, chunks, microFrom, microChunks, closure, allowExtension, windowMoves: moves, extensions,
    ...(mergeIndex === undefined ? {} : { mergeIndex }),
    // New keys only when they differ from the default (plan Global Constraints: FIFO default pins).
    ...(meso.model === "fifo" ? {} : { mesoModel: meso.model }), ...(meso.model === "ltm" && !meso.holes ? { mesoHoles: false } : {}),
    ...(meso.speedMps === MESO_SPEED_MPS ? {} : { mesoSpeedMps: meso.speedMps }), ...(ego ? { ego: { ...ego } } : {}) };
  return { manifest: { ...manifest, scenario_id: `${manifest.scenario_id}-micro`, closed_loop: { ...manifest.closed_loop, external_flow: true } },
    ...layout, fullScenario, demand, restrictions, chunks: ordered, moves, extensions, extensionEnabled, options, meso,
    ...(ego ? { ego, egoRoute: egoRoute(seed, ego) } : {}) };
}

// R10: route progress is measured along the route chunks' main lanes from the entry chunk; prefix[k] is the length of
// the first k route lanes, summed left to right as routeLength does, so prefix.at(-1) === routeLength(...).
function egoRoute(seed, ego) {
  const lengths = routeLaneLengths(seed, ego.entryChunk, ego.routeChunks);
  const prefix = [0];
  for (const length of lengths) prefix.push(prefix.at(-1) + length);
  const goalIndex = ego.entryChunk + ego.routeChunks - 1;
  return Object.freeze({ prefix: Object.freeze(prefix), length_m: prefix.at(-1), goalIndex,
    goalLaneId: generateCorridorChunk({ seed, index: goalIndex }).main.entry_lane_id });
}

const EGO_CHECKPOINT_MESSAGE = "Checkpoints are not supported in ego mode (AV port P2)";

function growCorridor(trial, count) {
  const previousEnd = trial.chunks.at(-1).index;
  const seed = trial.manifest.generation.seed;
  const added = Array.from({ length: count }, (_, at) => generateCorridorChunk({ seed, index: previousEnd + at + 1 }));
  const { map, ordered } = stitchCorridorChunks([...trial.chunks, ...added]);
  const layout = buildLayout(ordered, map, trial.merge?.index, trial.meso);
  const generation = { ...trial.manifest.generation, indexes: ordered.map(chunk => chunk.index),
    road_classes: ordered.map(chunk => chunk.main.road_class) };
  return { ...trial, ...layout, chunks: ordered, manifest: { ...trial.manifest, generation } };
}

function closedLaneAt(trial, tick) {
  const { restrictions } = trial;
  return restrictions && restrictions.tick <= tick && tick < restrictions.until_tick ? restrictions.lane_id : undefined;
}

export class HybridCorridorWorld {
  #trial;
  #micro;
  #upstream;
  #downstream;
  #tick;
  #cursor;
  #completed;
  #pending;
  #handoff;
  #byId;
  #window;
  #requestedWindow;
  #moveCursor;
  #extensionCursor;
  #appliedGrowth;
  // Ego mode only (AV port P2): the ego's last observed state, whether it was requested, the next lazy wave and the
  // count of trips removed by unloading (R9).
  #ego;
  #egoRequested;
  #nextWave;
  #unloaded;
  // Ego mode only (R12): completed trips and scene changes are counters; #completed and #appliedGrowth stay empty.
  #completedCount;
  #sceneRevision;
  // Ego mode only (C-154, ruling P2-T5c): ticks on which a seam_occupied follow deferral held the meso → micro handoff,
  // as { count (held runs), max_ticks (longest run), total_ticks }, and the current run ({ index, ticks, tick }).
  #seamHold;
  #holdRun;
  #detectors;
  #onDetectorCrossing;
  // Ego mode only: the message of a step that failed (EgoWindowOverrun, or a defensive guard after the world had
  // changed). Later steps refuse until reset (Task 3 review m1).
  #failed;

  // T2 consumes individual crossings to rebin a shared tick interval without putting detector data in frames.
  constructor({ onDetectorCrossing } = {}) {
    this.#onDetectorCrossing = onDetectorCrossing;
  }
  // Ego mode only: the ego's last micro row ({ lane_id, s_m, length_m, speed_mps }, null before spawn) and the pending
  // follow request that was deferred ({ index, ticks }) (R4–R6).
  #egoAgent;
  #deferral;
  // Ego mode only (Task 9): the last micro observation's vehicle IDs, true for a traffic vehicle (one the core drives) and
  // false for a physical actor. Pass-through rows are checked against it before the step changes anything.
  #microVehicles;

  reset(input) {
    // Ego mode generates demand lazily (R11), so the world keeps its own demand list and never edits the caller's trial.
    const trial = input.ego ? { ...input, demand: [...input.demand] } : input;
    const window = selectWindow(trial, trial.manifest.generation.micro_indexes[0]);
    const micro = new CorridorWorld();
    const observation = micro.reset(windowScenario(trial, window));
    const upstream = createMeso(trial.meso.model, window.upstream);
    const downstream = createMeso(trial.meso.model, window.downstream);
    this.#load({ trial, micro, upstream, downstream, window });
    return this.#observe(observation, upstream.observe(), downstream.observe(), false);
  }

  #load({ trial, micro, upstream, downstream, window, tick = 0, cursor = 0, completed = new Set(), handoff = [],
    requestedWindow, moveCursor = 0, extensionCursor = 0, appliedGrowth = [] }) {
    this.#trial = trial;
    this.#micro = micro;
    this.#upstream = upstream;
    this.#downstream = downstream;
    this.#tick = tick;
    this.#cursor = cursor;
    this.#completed = completed;
    this.#handoff = handoff;
    this.#byId = new Map(trial.demand.map(trip => [trip.id, trip]));
    this.#window = window;
    this.#requestedWindow = requestedWindow;
    this.#moveCursor = moveCursor;
    this.#extensionCursor = extensionCursor;
    this.#appliedGrowth = appliedGrowth;
    this.#ego = null;
    this.#egoRequested = false;
    this.#nextWave = trial.ego ? wavesThrough(0, trial.manifest.duration_ticks) : undefined;
    this.#unloaded = 0;
    this.#completedCount = 0;
    this.#sceneRevision = 0;
    this.#seamHold = { count: 0, max_ticks: 0, total_ticks: 0 };
    this.#holdRun = undefined;
    this.#detectors = trial.ego ? new Map() : undefined;
    this.#failed = undefined;
    this.#egoAgent = null;
    this.#deferral = undefined;
    this.#microVehicles = new Map();
  }

  // R10: an ego run ends at the goal or at its time limit.
  get done() {
    return this.#trial !== undefined && (this.#tick === this.#trial.manifest.duration_ticks || this.#ego?.goal_reached === true);
  }

  // Task 6 detector totals, starting with simulation ticks 1..binTicks. Return detached rows.
  detectorCounts() {
    requireValid(this.#trial?.ego, "detectorCounts requires an ego trial");
    const { entryChunk, detectorEvery } = this.#trial.ego;
    const counts = {};
    for (let index = entryChunk + detectorEvery; index <= this.#trial.egoRoute.goalIndex; index += detectorEvery) {
      const detector = this.#detectors.get(index);
      const bins = Array(detector?.length ?? 0).fill(0);
      if (detector) for (const [bin, count] of detector.counts) bins[bin] = count;
      counts[index] = bins;
    }
    return counts;
  }

  #recordDetector(laneId, agentId, tick) {
    const { chunks, sectionInfo, ego, egoRoute } = this.#trial;
    const index = chunks[sectionInfo.get(laneId).ordinal].index;
    const offset = index - ego.entryChunk;
    if (offset <= 0 || index > egoRoute.goalIndex || offset % ego.detectorEvery !== 0) return;
    const bin = Math.floor((tick - 1) / ego.binTicks);
    let detector = this.#detectors.get(index);
    if (!detector) this.#detectors.set(index, detector = { counts: new Map(), length: 0 });
    detector.counts.set(bin, (detector.counts.get(bin) ?? 0) + 1);
    detector.length = bin + 1;
    this.#onDetectorCrossing?.({ chunkIndex: index, agentId, tick });
  }

  // The ego's policy row, shaped like the core's traffic-policy vehicle row, or null before spawn (ego mode only).
  egoRow() {
    requireValid(this.#trial?.ego, "egoRow requires an ego trial");
    const state = this.#ego;
    if (!state?.spawned) return null;
    const { ego, egoRoute, chunks } = this.#trial;
    const last = Math.min(egoRoute.goalIndex, chunks.at(-1).index);
    const lanes = chunks.filter(chunk => chunk.index >= state.chunk_index && chunk.index <= last).map(chunk => chunk.main.entry_lane_id);
    return { agent_id: ego.id, type: "car", destination_lane_id: egoRoute.goalLaneId, route_lane_ids: lanes.length ? lanes : [state.lane_id],
      route_s_m: state.route_s_m, remaining_route_m: state.remaining_route_m, cruise_speed_mps: ego.desiredMps };
  }

  // R12 (T5): the sizes of the ego-mode state that unloading must keep bounded. reservedIds is private to CorridorWorld
  // and rebuilt from the window's rows at every shift, so it is not listed.
  egoStateSizes() {
    requireValid(this.#trial?.ego, "egoStateSizes requires an ego trial");
    const { chunks, sections, sectionInfo, demand, manifest } = this.#trial;
    return { chunks: chunks.length, sections: sections.length, section_info: sectionInfo.size, by_id: this.#byId.size,
      pending_demand: demand.length, loaded_chunks: manifest.generation.indexes.length };
  }

  // Extension and unloading change the scene; the revision counts the changes (ego mode: R8, R9).
  #revision() {
    if (this.#trial.ego) return { scene_revision: this.#sceneRevision };
    return this.#trial.extensionEnabled ? { scene_revision: this.#appliedGrowth.length } : {};
  }

  getScene() {
    requireValid(this.#trial, "Call reset before reading the exploration scene");
    return structuredClone({ ...sceneMessage(this.#trial), ...this.#revision() });
  }

  checkpoint() {
    requireValid(this.#trial, "Call reset before saving the exploration world");
    requireAction(!this.#trial.ego, EGO_CHECKPOINT_MESSAGE);
    return sealExplorationCheckpoint({ trial: this.#trial.options, tick: this.#tick, window_index: this.#window.indexes[0],
      requested_window_index: this.#requestedWindow ?? null, growth: this.#appliedGrowth, completed_ids: [...this.#completed],
      handoff_ids: this.#handoff.map(trip => trip.id), micro: this.#micro.checkpointExactFlow(),
      upstream: this.#upstream.checkpoint(), downstream: this.#downstream.checkpoint() });
  }

  restore(snapshot) {
    requireAction(!this.#trial?.ego, EGO_CHECKPOINT_MESSAGE);
    const saved = openExplorationCheckpoint(snapshot);
    requireAction(saved.trial?.ego === undefined, EGO_CHECKPOINT_MESSAGE);
    const initial = createExplorationTrial(saved.trial);
    const tick = saved.tick;
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && tick <= initial.manifest.duration_ticks && saved.micro?.tick === tick,
      "Invalid exploration checkpoint clock");
    const { added, extensionCursor } = inspectSavedGrowth(saved.growth, tick, initial, validExtensionSize, extendedSizeFits);
    const trial = added ? growCorridor(initial, added) : initial;
    const window = selectWindow(trial, saved.window_index);
    const requested = saved.requested_window_index;
    requireValid(requested === null || (requested !== saved.window_index &&
      windowFits(requested, trial.chunks[0].index, trial.chunks.length, window.indexes.length)), "Invalid exploration checkpoint pending window");
    const closed = closedLaneAt(trial, tick - 1);
    const upstream = restoreMesoForWindow(saved.upstream, window.upstream, tick, closed, trial.meso.model);
    const downstream = restoreMesoForWindow(saved.downstream, window.downstream, tick, closed, trial.meso.model);
    const micro = new CorridorWorld();
    const observation = micro.restoreExactFlow(windowScenario(trial, window), saved.micro);
    const requestedTrips = trial.demand.filter(trip => trip.request_tick <= tick);
    const { handoff, completed } = verifySavedTrips(saved, requestedTrips);
    const moveCursor = trial.moves.filter(move => move.tick < tick).length;
    this.#load({ trial, micro, upstream, downstream, window, tick, cursor: requestedTrips.length, handoff, completed,
      requestedWindow: requested ?? undefined, moveCursor, extensionCursor, appliedGrowth: saved.growth });
    return this.#observe(observation, upstream.observe(), downstream.observe(), window.downstream[0].id === closed);
  }

  #observe(observation, upstream, downstream, downstream_closed) {
    this.#pending = Object.values(observation.pending).reduce((a, b) => a + b, 0);
    const egoMode = Boolean(this.#trial.ego);
    if (egoMode) {
      this.#microVehicles = new Map(observation.agents.map(agent => [agent.id, agent.physics_state === undefined]));
      this.#ego = this.#observeEgo(observation);
    }
    // The ego counts as one requested trip from its entry tick; it stays in micro_pending or micro_active.
    const exploration = { requested: this.#cursor + (this.#egoRequested ? 1 : 0),
      completed: egoMode ? this.#completedCount : this.#completed.size, upstream, downstream,
      micro_active: observation.agents.length, micro_pending: this.#pending, in_transfer: this.#handoff.length, downstream_closed,
      window_indexes: [...this.#window.indexes],
      ...(this.#requestedWindow === undefined ? {} : { requested_window_index: this.#requestedWindow }),
      ...(egoMode ? { ego: { ...this.#ego }, unloaded: this.#unloaded, loaded_chunks: this.#trial.chunks.length,
        seam_hold: { ...this.#seamHold } } : {}) };
    requireValid(exploration.requested === exploration.completed + upstream.pending + upstream.in_sections + downstream.pending +
      downstream.in_sections + exploration.micro_active + exploration.micro_pending + exploration.in_transfer + (egoMode ? this.#unloaded : 0),
    `Cross-scale trip accounting differs at tick ${observation.tick}`);
    const closure = closedLaneAt(this.#trial, observation.tick);
    return { ...observation, closed_lane_ids: closure ? [closure] : [], exploration, ...this.#revision() };
  }

  // R3, R7, R10: the ego's state from the micro observation. Route progress counts the route lanes before the ego's lane
  // plus its lane-local s_m; the margins are distances along the window's main lanes from the ego centre to its ports.
  #observeEgo(observation) {
    const { ego, egoRoute, sectionInfo, chunks } = this.#trial;
    const agent = observation.agents.find(row => row.id === ego.id);
    if (!agent) {
      requireValid(!this.#ego?.spawned, `The ego left the microscopic window at tick ${observation.tick}`);
      return { id: ego.id, spawned: false, lane_id: null, chunk_index: null, route_s_m: null, remaining_route_m: null,
        rear_margin_m: null, front_margin_m: null, observation_complete: null, goal_reached: false };
    }
    requireValid(this.#window.laneIds.has(agent.lane_id), `The ego is off the window's main lanes at tick ${observation.tick}`);
    // A physics-driven ego (D1b) is placed from its pose; the core still reports the lane its body occupies.
    const { lane_id, s_m } = agent.physics_state === undefined ? agent
      : nearestStation(this.#trial.map.lanes.filter(lane => this.#window.laneIds.has(lane.id)), agent.position_m);
    const info = sectionInfo.get(lane_id);
    const chunk_index = chunks[info.ordinal].index;
    const routeAt = Math.min(Math.max(0, chunk_index - ego.entryChunk), ego.routeChunks);
    const route_s_m = egoRoute.prefix[routeAt] + s_m;
    this.#egoAgent = { lane_id, s_m, length_m: agent.length_m, speed_mps: Math.hypot(...agent.velocity_mps) };
    const { rear_margin_m, front_margin_m } = this.#egoMargins(this.#window);
    return { id: ego.id, spawned: true, lane_id, chunk_index, route_s_m,
      remaining_route_m: Math.max(0, egoRoute.length_m - route_s_m), rear_margin_m, front_margin_m,
      observation_complete: Math.min(rear_margin_m, front_margin_m) >= ego.radiusM,
      goal_reached: this.#ego?.goal_reached === true || route_s_m >= egoRoute.length_m };
  }

  #egoMargins(window) {
    const { lane_id: egoLaneId, s_m: egoS, length_m: egoLengthM } = this.#egoAgent;
    return windowMargins({ trial: this.#trial, window, egoLaneId, egoS, egoLengthM });
  }

  // R6, C-152: at step start, before any state changes, end the episode when the next step could carry the ego's front
  // past the window exit.
  #checkOverrun() {
    if (!this.#egoAgent) return;
    const { front_margin_m, exit_margin_m } = this.#egoMargins(this.#window);
    if (egoOverrunCheck({ exitMarginM: exit_margin_m, cruiseMps: this.#trial.ego.desiredMps, speedMps: this.#egoAgent.speed_mps,
      stepS: stepSeconds })) throw new EgoWindowOverrun(this.#tick, front_margin_m, exit_margin_m);
  }

  // R4: desired window start = ego chunk − behindChunks; requested through the #requestedWindow retry path when it lies
  // ahead of the current start (and of any pending request).
  #followEgo() {
    const { ego } = this.#trial;
    if (!ego.followWindow || !this.#ego?.spawned) return;
    const desired = this.#ego.chunk_index - ego.behindChunks;
    const current = this.#requestedWindow ?? this.#window.indexes[0];
    if (desired > current) this.#requestedWindow = desired;
  }

  // R8: when fewer than mesoAheadChunks chunks lie beyond the front of the window this step may move to (the pending
  // request, else the current window), extend by extendBatch, capped at goal chunk + aheadChunks + mesoAheadChunks.
  // Afterwards the target window must fit the loaded chunks; a target that does not is an error, not a silent skip
  // (Task 4 carry m2), because R8 keeps mesoAheadChunks ahead of every target up to the goal. The request (and any
  // extension) is already applied when it throws, so the step fails and latches (review m3).
  #extendAhead() {
    const { ego, egoRoute, chunks } = this.#trial;
    const target = this.#requestedWindow ?? this.#window.indexes[0];
    const size = this.#window.indexes.length;
    const last = chunks.at(-1).index;
    const cap = egoRoute.goalIndex + ego.aheadChunks + ego.mesoAheadChunks;
    const count = !ego.preload && last - (target + size - 1) < ego.mesoAheadChunks
      ? Math.max(0, Math.min(ego.extendBatch, cap - last)) : 0;
    if (count) requireValid(extendedSizeFits(chunks[0].index, chunks.length + count), "Ego extension exceeds the loaded chunk or index limit");
    const extension = count ? this.#extend(count) : null;
    const loaded = this.#trial.chunks;
    requireValid(windowFits(target, loaded[0].index, loaded.length, size),
      `Follow target ${target} is beyond the loaded chunks (R8): chunks ${loaded[0].index}..${loaded.at(-1).index}, window of ${size}`);
    return extension;
  }

  // R4, R5: a follow request that cannot be applied this step is kept and retried; the first deferred tick of each
  // request (one requested index) is reported.
  #defer(reason) {
    const index = this.#requestedWindow;
    if (this.#deferral?.index === index) {
      this.#deferral.ticks++;
      this.#deferral.reason = reason;
      return null;
    }
    this.#deferral = { index, ticks: 1, reason };
    return { requested_index: index, reason };
  }

  // C-154, ruling P2-T5c: a held run is consecutive held ticks for one requested index.
  #countHold(tick) {
    const index = this.#requestedWindow;
    const run = this.#holdRun;
    if (run?.index === index && run.tick === tick - 1) run.ticks++;
    else {
      this.#holdRun = { index, ticks: 1 };
      this.#seamHold.count++;
    }
    this.#holdRun.tick = tick;
    this.#seamHold.total_ticks++;
    this.#seamHold.max_ticks = Math.max(this.#seamHold.max_ticks, this.#holdRun.ticks);
  }

  // R11, R12: generate the wave trips lazily, one wave ahead of the tick.
  #growDemand(tick) {
    const { manifest, demand } = this.#trial;
    const through = wavesThrough(tick, manifest.duration_ticks);
    if (this.#nextWave >= through) return;
    const added = createWaveDemand({ seed: manifest.generation.seed, fromWave: this.#nextWave, toWave: through });
    for (const trip of added) {
      demand.push(trip);
      this.#byId.set(trip.id, trip);
    }
    this.#nextWave = through;
  }

  #extend(count) {
    const previous = this.#trial;
    const next = growCorridor(previous, count);
    const window = selectWindow(next, this.#window.indexes[0]);
    const scene_revision = (previous.ego ? this.#sceneRevision : this.#appliedGrowth.length) + 1;
    const scene = structuredClone({ ...sceneMessage(next), scene_revision });
    this.#downstream.appendPath(previous.sections.at(-1).id, next.sections.slice(previous.sections.length));
    this.#trial = next;
    this.#window = window;
    // R12: ego mode keeps only the revision counter (no checkpoint needs the growth history).
    if (previous.ego) this.#sceneRevision = scene_revision;
    else this.#appliedGrowth.push({ tick: this.#tick, chunks: count });
    return { scene, event: { scene_revision, previous_end_index: previous.chunks.at(-1).index,
      added_indexes: next.chunks.slice(previous.chunks.length).map(chunk => chunk.index) } };
  }

  // R9, C-153: drop the first count chunks (all upstream meso, behind the window). The layout is rebuilt with buildLayout
  // from the remaining chunks, as growCorridor does, so sectionInfo.ordinal is relative to the new first chunk
  // (selectWindow uses it). The upstream meso is rebuilt from its checkpoint without the dropped sections and their
  // queued and pending trips, which leave the model and are counted in unloaded. meso-network.mjs is unchanged.
  #unload(count) {
    const previous = this.#trial;
    const removedChunks = previous.chunks.slice(0, count);
    const { map, ordered } = stitchCorridorChunks(previous.chunks.slice(count));
    const layout = buildLayout(ordered, map, previous.merge?.index, previous.meso);
    const dropped = new Set(previous.sections.filter(section => !layout.sectionInfo.has(section.id)).map(section => section.id));
    const generation = { ...previous.manifest.generation, indexes: ordered.map(chunk => chunk.index),
      road_classes: ordered.map(chunk => chunk.main.road_class) };
    const next = { ...previous, ...layout, chunks: ordered, manifest: { ...previous.manifest, generation } };
    const window = selectWindow(next, this.#window.indexes[0]);
    const saved = this.#upstream.checkpoint();
    const removed = [];
    for (const section of saved.sections) if (dropped.has(section.id)) removed.push(...section.queue.map(row => row.trip.id));
    for (const row of saved.pending) if (dropped.has(row.entry_section_id)) removed.push(row.id);
    const kept = saved.sections.filter(section => !dropped.has(section.id));
    requireValid(kept.length === window.upstream.length && kept.every((section, at) => section.id === window.upstream[at].id),
      "Unloading must drop only upstream meso sections behind the window");
    const upstream = restoreMeso({ ...saved, sections: kept, pending: saved.pending.filter(row => !dropped.has(row.entry_section_id)),
      closed_sections: saved.closed_sections.filter(id => !dropped.has(id)),
      last_grants: Object.fromEntries(Object.entries(saved.last_grants).filter(([to, from]) => !dropped.has(to) && !dropped.has(from))) },
    { migrated: true });
    for (const id of removed) this.#byId.delete(id);
    this.#unloaded += removed.length;
    this.#trial = next;
    this.#window = window;
    this.#upstream = upstream;
    const scene_revision = ++this.#sceneRevision;
    return { scene: structuredClone({ ...sceneMessage(next), scene_revision }),
      event: { removed_indexes: removedChunks.map(chunk => chunk.index), removed_agent_ids: removed, scene_revision } };
  }

  // Returns { shift, deferred }: the window_shift event data, and in ego mode the window_shift_deferred event data.
  #moveWindow(decisionClosed) {
    const egoMode = Boolean(this.#trial.ego);
    const none = { shift: null, deferred: null };
    if (this.#requestedWindow === this.#window.indexes[0]) this.#requestedWindow = undefined;
    if (this.#requestedWindow === undefined) return none;
    // Task 9 (D1b): flow migration carries no physical actor (that is D2, AV P3), so while the micro world holds one (an
    // injected object included) the window waits. The same predicate as the micro world's checkpoint guard (C-150).
    if (egoMode && this.#micro.hasPhysicalActors()) return { shift: null, deferred: this.#defer("physical_actor") };
    // A trip in transfer at the exit seam holds the window, as before (spec §7.1: 跨接縫或交接中的車).
    if (this.#handoff.length) return egoMode ? { shift: null, deferred: this.#defer("seam_occupied") } : none;
    const window = selectWindow(this.#trial, this.#requestedWindow);
    if (egoMode && this.#egoAgent) {
      // R5: the strand guard runs before any repartitionWindow call in ego mode.
      const { rear_margin_m, front_margin_m } = this.#egoMargins(window);
      const check = egoWindowCheck({ windowLaneIds: window.laneIds, egoLaneId: this.#egoAgent.lane_id,
        rearMarginM: rear_margin_m, frontMarginM: front_margin_m });
      if (!check.ok) return { shift: null, deferred: this.#defer(check.reason) };
    }
    const next = repartitionWindow({ trial: this.#trial, window, micro: this.#micro, upstream: this.#upstream,
      downstream: this.#downstream, trips: this.#byId, decisionClosed });
    if (!next) return egoMode ? { shift: null, deferred: this.#defer("seam_occupied") } : none;
    const event = { from_indexes: [...this.#window.indexes], to_indexes: [...window.indexes],
      to_micro: next.toMicro.length, to_meso: next.toMeso.length, to_micro_agent_ids: next.toMicro, to_meso_agent_ids: next.toMeso,
      // micro → meso sections start without holes (spec §6.5, R14); FIFO events are unchanged.
      ...(this.#trial.meso.model === "ltm" ? { holes_reset: true } : {}),
      ...(egoMode ? { deferred_ticks: this.#deferral?.index === this.#requestedWindow ? this.#deferral.ticks : 0 } : {}) };
    this.#deferral = undefined;
    this.#window = window;
    this.#requestedWindow = undefined;
    this.#micro = next.micro;
    this.#upstream = next.upstream;
    this.#downstream = next.downstream;
    return { shift: event, deferred: null };
  }

  // Task 9: speed_caps, lane_change_requests and physics (ego mode), checked against the last micro observation and
  // returned unchanged for the inner micro world's step. Rows that name a vehicle outside micro, a malformed cap or
  // lane-change row, and an object that takes a trip ID throw InvalidExplorationAction here, before any state changes.
  // The rest of a physics row (poses, overlaps, ...) is checked by the micro world inside the step, as in synchronous mode.
  // Lane-change requests are forwarded, never pre-judged (R19). Ids are checked against the micro world as it was at step
  // start; a vehicle that this step's window shift moves to meso is then refused by the micro world itself.
  #passThrough(actions) {
    const forwarded = {};
    const inMicro = (id, traffic, key) => requireAction(traffic ? this.#microVehicles.get(id) === true : this.#microVehicles.has(id),
      `${key} row ${typeof id === "string" ? id : JSON.stringify(id)} is not a vehicle in the microscopic window` +
      `${traffic ? " driven by the core" : ""} at tick ${this.#tick}`);
    if (actions.speed_caps !== undefined) {
      const caps = parsedRows(() => parseSpeedCaps(actions.speed_caps, "speed cap"));
      for (const id of caps.keys()) inMicro(id, true, "speed_caps");
      forwarded.speed_caps = actions.speed_caps;
    }
    if (actions.lane_change_requests !== undefined) {
      const requests = parsedRows(() => parseLaneChangeRequests(actions.lane_change_requests));
      for (const id of requests.keys()) inMicro(id, true, "lane_change_requests");
      forwarded.lane_change_requests = actions.lane_change_requests;
    }
    const { physics } = actions;
    if (physics !== undefined) {
      requireAction(isRecord(physics) && Object.keys(physics).every(key => PHYSICS_KEYS.includes(key)),
        `Ego-mode physics accepts only ${PHYSICS_KEYS.join(", ")} (other keys: AV P3 / D2)`);
      for (const key of PHYSICS_KEYS) requireAction(physics[key] === undefined || Array.isArray(physics[key]), `Expected a physics.${key} array`);
      for (const key of ["moving", "disabled"]) {
        for (const row of physics[key] ?? []) inMicro(isRecord(row) ? row.agent_id : row, false, `physics.${key}`);
      }
      for (const id of physics.cleared ?? []) inMicro(id, false, "physics.cleared");
      const ego = this.#trial.ego.id;
      for (const id of [...(physics.objects ?? []).map(row => (isRecord(row) ? row.id : row)), ...(physics.cleared_objects ?? [])]) {
        requireAction(!(typeof id === "string" && (TRIP_ID.test(id) || id === ego)),
          `Physics object ${id} takes a trip ID; trips may later enter the microscopic window`);
      }
      forwarded.physics = physics;
    }
    return forwarded;
  }

  step(actions = {}) {
    requireValid(this.#failed === undefined, `The hybrid corridor failed on an earlier step (${this.#failed}); call reset`);
    if (!this.#trial?.ego) return this.#step(actions);
    try {
      return this.#step(actions);
    } catch (error) {
      // Action errors are thrown before the world changes; any other error may leave it part-stepped.
      if (!(error instanceof InvalidExplorationAction)) this.#failed = error.message;
      throw error;
    }
  }

  #step(actions) {
    requireValid(this.#trial && this.#tick < this.#trial.manifest.duration_ticks, "Call reset before stepping the hybrid corridor");
    requireValid(!this.#ego?.goal_reached, "The ego reached its goal; the run has ended");
    requireAction(isRecord(actions) && Object.keys(actions).every(key => key === "window_index" || key === "extend_chunks" ||
      this.#trial.ego && PASS_THROUGH_KEYS.includes(key)), "Invalid exploration actions");
    let passThrough = {};
    if (this.#trial.ego) {
      // R8: the window follows the ego and extension ahead is automatic, so a manual move (behind the ego or not) and a
      // manual extension are refused before anything changes.
      requireAction(actions.window_index === undefined, "Manual window_index is rejected in ego mode (the window follows the ego, R4)");
      requireAction(actions.extend_chunks === undefined, "Manual extend_chunks is rejected in ego mode (extension ahead is automatic, R8)");
      passThrough = this.#passThrough(actions);
      this.#checkOverrun();
    }
    const { demand, moves, chunks, extensions, extensionEnabled } = this.#trial;
    const from = chunks[0].index;
    const scheduled = extensions[this.#extensionCursor]?.tick === this.#tick ? extensions[this.#extensionCursor] : null;
    const manual = actions.extend_chunks;
    if (manual !== undefined) {
      requireAction(extensionEnabled && validExtensionSize(manual), "Invalid or disabled corridor extension");
      requireAction(!scheduled, "A scheduled extension is due on this step");
      const reserved = extensions.slice(this.#extensionCursor).reduce((count, row) => count + row.chunks, 0);
      requireAction(extendedSizeFits(from, chunks.length + manual + reserved), "Corridor extension exceeds the loaded, reserved or index limit");
    }
    const count = scheduled?.chunks ?? manual ?? 0;
    if (actions.window_index !== undefined) requireAction(windowFits(actions.window_index, from, chunks.length + count, this.#window.indexes.length),
      "Microscopic window requires upstream and downstream chunks");
    let extension = count ? this.#extend(count) : null;
    if (scheduled) this.#extensionCursor++;
    const decision_tick = this.#tick;
    const tick = decision_tick + 1;
    const closed = closedLaneAt(this.#trial, decision_tick);
    if (moves[this.#moveCursor]?.tick === decision_tick) this.#requestedWindow = moves[this.#moveCursor++].micro_from;
    if (actions.window_index !== undefined) this.#requestedWindow = actions.window_index;
    if (this.#trial.ego) {
      this.#followEgo();
      extension = this.#extendAhead();
    }
    const { shift, deferred } = this.#moveWindow(closed);
    // R9: after a successful shift, the chunks behind the window beyond upstreamChunks are unloaded in the same step.
    const unloadCount = this.#trial.ego && shift ? unloadPolicy({ upstreamCount: this.#window.indexes[0] - this.#trial.chunks[0].index,
      upstreamChunks: this.#trial.ego.upstreamChunks, unload: this.#trial.ego.unload }) : 0;
    const unloading = unloadCount ? this.#unload(unloadCount) : null;
    const scene = unloading?.scene ?? extension?.scene;
    const deferredNow = Boolean(this.#trial.ego) && this.#requestedWindow !== undefined && this.#deferral?.index === this.#requestedWindow;
    const { route, ports, upstream: left, downstream: right } = this.#window;
    const blockedOutlet = right[0].id === closed;
    const nextOutletClosed = right[0].id === closedLaneAt(this.#trial, tick);
    const closes = sections => sections.some(section => section.id === closed) ? [closed] : [];
    const arrivals = [];
    const { ego } = this.#trial;
    if (ego) {
      // R12: requested rows leave trial.demand; #cursor stays the requested count.
      this.#growDemand(tick);
      while (demand[0]?.request_tick === tick) {
        arrivals.push(demand.shift());
        this.#cursor++;
      }
      requireValid(!(demand[0]?.request_tick < tick), `Lazy demand fell behind at tick ${tick}: ${demand[0]?.id} was due earlier`);
    } else {
      while (demand[this.#cursor]?.request_tick === tick) arrivals.push(demand[this.#cursor++]);
    }
    const first = ego ? demandSourceSection({ window: this.#window, trial: this.#trial, unload: ego.unload }) : this.#trial.sections[0].id;
    const rightEntry = right[0].id;
    const rightArrivals = this.#handoff.map(trip => ({ ...trip, entry_section_id: rightEntry }));
    const leftArrivals = [];
    const localArrivals = [];
    for (const trip of arrivals) {
      const start = trip.source_lane_id ?? first;
      if (this.#window.laneIds.has(start)) localArrivals.push(asArrival(trip, { start, end: route.end }, tick));
      else {
        const queue = this.#window.upstreamIds.has(start) ? leftArrivals : rightArrivals;
        queue.push({ ...trip, entry_section_id: start });
      }
    }
    // R3: the ego enters micro directly, as a local arrival on the window's first lane at its entry tick; never in meso.
    if (ego && tick === ego.entryTick) {
      localArrivals.push(asArrival({ id: ego.id, type: "car", request_tick: tick, desired_mps: ego.desiredMps }, route, tick));
      this.#egoRequested = true;
    }
    const downstream = this.#downstream.step({ arrivals: rightArrivals, outlet_capacity: 1, closed_sections: closes(right) });
    const mainPending = this.#trial.merge ? this.#micro.pendingAt(route.start) : this.#pending;
    const inletCapacity = closed === route.start ? 0 : Math.max(0, INLET_PENDING_LIMIT - mainPending);
    // C-154: a follow request deferred this step (the window did not move) for seam_occupied holds the meso → micro handoff.
    const held = Boolean(ego) && deferredNow && followInletHold({ deferralReason: this.#deferral.reason, inletHold: ego.inletHold !== false });
    if (held) this.#countHold(decision_tick);
    const upstream = this.#upstream.step({ arrivals: leftArrivals, closed_sections: closes(left),
      outlet_capacity: held ? 0 : inletCapacity });
    const result = this.#micro.step({ arrivals: [...upstream.departures.map(trip => asArrival(trip, route, tick)), ...localArrivals],
      receiving_slots: nextOutletClosed ? 0 : Math.min(1, downstream.observation.entry_slots[rightEntry]), ...passThrough });

    const stamp = (type, data) => ({ type, tick, decision_tick, ...data });
    const transfer = (direction, trip, port) => stamp("scale_transfer", { direction, agent_id: trip.id,
      agent_type: trip.type, request_tick: trip.request_tick, boundary_id: port.id, position_m: [...port.position_m] });
    const exits = result.events.filter(event => event.type === "despawn" && event.reason === "boundary_transfer");
    if (ego) {
      for (const { trip, to_section_id } of upstream.transfers) this.#recordDetector(to_section_id, trip.id, tick);
      for (const trip of upstream.departures) this.#recordDetector(route.start, trip.id, tick);
      for (const event of result.events) {
        if (event.type === "lane_enter") this.#recordDetector(event.lane_id, event.agent_id, tick);
      }
      for (const event of exits) this.#recordDetector(rightEntry, event.agent_id, tick);
      for (const { trip, to_section_id } of downstream.transfers) this.#recordDetector(to_section_id, trip.id, tick);
    }
    const target = this.#trial.merge?.target_lane_id;
    const mesoMerges = target ? [...upstream.transfers, ...downstream.transfers].filter(row => row.to_section_id === target).map(row =>
      stamp("meso_merge_transfer", { agent_id: row.trip.id, agent_type: row.trip.type,
        approach_lane_id: row.from_section_id, target_lane_id: target, request_tick: row.trip.request_tick })) : [];
    this.#handoff = exits.map(event => this.#byId.get(event.agent_id));
    this.#tick = tick;
    for (const trip of downstream.departures) {
      if (ego) {
        // R12: a completed trip leaves #byId; a duplicate completion is a trip no longer there.
        requireValid(this.#byId.delete(trip.id), `Duplicate completed exploration trip ${trip.id}`);
        this.#completedCount++;
        continue;
      }
      requireValid(!this.#completed.has(trip.id), `Duplicate completed exploration trip ${trip.id}`);
      this.#completed.add(trip.id);
    }
    const terminal = extensionEnabled ? { terminal_index: this.#trial.chunks.at(-1).index } : {};
    const observation = this.#observe(result.observation, upstream.observation, downstream.observation, blockedOutlet);
    return {
      ...result,
      ...(ego ? { done: this.done, end_reason: this.#ego.goal_reached ? "goal_reached" : result.end_reason } : {}),
      ...(scene ? { scene_update: scene } : {}),
      observation,
      events: [
        ...(extension ? [stamp("network_extend", extension.event)] : []),
        ...(deferred ? [stamp("window_shift_deferred", deferred)] : []),
        ...(shift ? [stamp("window_shift", shift)] : []),
        ...(unloading ? [stamp("network_unload", unloading.event)] : []),
        ...arrivals.map(trip => stamp("network_arrival", { agent_id: trip.id, agent_type: trip.type })),
        ...upstream.departures.map(trip => transfer("meso_to_micro", trip, ports.entry)),
        ...result.events,
        ...mesoMerges,
        ...this.#handoff.map(trip => transfer("micro_to_meso", trip, ports.exit)),
        ...downstream.departures.map(trip => stamp("network_exit", { agent_id: trip.id, agent_type: trip.type, request_tick: trip.request_tick, ...terminal })),
      ],
    };
  }
}

function summarizeRun(trial, hybrid) {
  const world = hybrid ? new HybridCorridorWorld() : new CorridorWorld();
  const scenario = hybrid ? trial : trial.fullScenario;
  world.reset(scenario);
  const trace = createHash("sha256");
  const byId = new Map(trial.demand.map(trip => [trip.id, trip]));
  const completed_by_type = { car: 0, motorcycle: 0 };
  const completed_by_origin = { mainline: 0, ramp: 0 };
  const travelByOrigin = { mainline: [], ramp: [] };
  const merge_events = { micro: 0, meso: 0 };
  const completed = new Set();
  const travel = [];
  const shifts = [];
  const extensions = [];
  const exitsByTerminal = new Map();
  let peak_micro_agents = 0;
  let closure_queue_peak = 0;
  let peak_meso_agents = 0;
  const gateX = trial.sectionInfo.get(trial.restrictions?.lane_id)?.x_m;
  const mergeTarget = trial.merge?.target_lane_id;
  let result;
  do {
    result = world.step();
    trace.update(JSON.stringify(result));
    const { agents, exploration } = result.observation;
    peak_micro_agents = Math.max(peak_micro_agents, agents.length);
    if (exploration) peak_meso_agents = Math.max(peak_meso_agents, exploration.upstream.in_sections + exploration.downstream.in_sections);
    const gateWait = exploration?.downstream_closed ? "boundary_queue" : "closure";
    if (result.observation.closed_lane_ids.length && agents.some(agent => agent.wait_reason === gateWait)) {
      const queued = agents.filter(agent => agent.position_m[0] < gateX &&
        (agent.wait_reason === gateWait || agent.wait_reason === "queue"));
      closure_queue_peak = Math.max(closure_queue_peak, queued.length);
    }
    for (const event of result.events) {
      if (event.type === "window_shift") shifts.push(event);
      if (event.type === "network_extend") extensions.push(event);
      if (mergeTarget && event.type === "lane_enter" && event.lane_id === mergeTarget) merge_events.micro++;
      if (event.type === "meso_merge_transfer") merge_events.meso++;
      if (event.type !== (hybrid ? "network_exit" : "despawn")) continue;
      const trip = byId.get(event.agent_id);
      requireValid(trip && !completed.has(trip.id) && trip.type === event.agent_type, "Invalid or duplicate route completion");
      completed.add(trip.id);
      completed_by_type[trip.type]++;
      if (event.terminal_index !== undefined) exitsByTerminal.set(event.terminal_index, (exitsByTerminal.get(event.terminal_index) ?? 0) + 1);
      const origin = trip.source_lane_id ? "ramp" : "mainline";
      const duration = event.tick - trip.request_tick;
      completed_by_origin[origin]++;
      travelByOrigin[origin].push(duration);
      travel.push(duration);
    }
  } while (!result.done);
  return { completed: completed.size, completed_by_type, unfinished: trial.demand.length - completed.size,
    peak_micro_agents, peak_meso_agents, closure_queue_peak,
    ...(extensions.length ? { extensions, exits_by_terminal: Object.fromEntries(exitsByTerminal) } : {}),
    ...(trial.merge ? { completed_by_origin, merge_events, travel_time_by_origin: {
      mainline: travelSummary(travelByOrigin.mainline), ramp: travelSummary(travelByOrigin.ramp),
    } } : {}),
    ...(hybrid && trial.moves.length ? { window_shifts: shifts,
      ...(result.observation.exploration.requested_window_index === undefined ? {} :
        { pending_window_index: result.observation.exploration.requested_window_index }) } : {}),
    travel_time: travelSummary(travel),
    trace_sha256: trace.digest("hex") };
}

function travelSummary(travel) {
  travel.sort((a, b) => a - b);
  return { mean_s: travel.length ? seconds(travel.reduce((total, ticks) => total + ticks, 0) / travel.length) : null,
    p90_s: travel.length ? seconds(travel[Math.ceil(travel.length * 0.9) - 1]) : null };
}

export function runHybridSummary(trial) {
  return summarizeRun(trial, true);
}

export function runFullMicroSummary(trial) {
  return summarizeRun(trial, false);
}

export function runExplorationComparison(trial) {
  const live = trial.extensions.length > 0;
  return { experiment: live ? "procedural-corridor-live-extension-v1" : "procedural-corridor-scale-comparison-v1", generation: trial.manifest.generation,
    duration_s: seconds(trial.manifest.duration_ticks), requested: trial.demand.length,
    demand_sha256: createHash("sha256").update(JSON.stringify(trial.demand)).digest("hex"),
    ...(live ? {} : { full_micro: summarizeRun(trial, false) }), hybrid: summarizeRun(trial, true) };
}
