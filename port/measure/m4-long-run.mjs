// AV port P2, Task 8, M4: long-corridor runs on the hybrid backend (spec §7.4 M4; plan Task 8, rulings R9, R12, R16, R18).
//
//   node port/measure/m4-long-run.mjs (--km 10|100 | --route-chunks N) --mode timing|rss|hash|replay --planner B-RULE|B-CAP
//     [--unload off] --seed 1 --out <file> [--repeats 5] [--run-dir <dir>] [--ledger <file>]
//     [--trial-seed N --entry-tick T --c154 off]       the C-154-off contrast (ruling P2-T5c: seed 47, entry tick 800)
//     --mode replay --of <hash record>                  replays that run's actions.jsonl in a fresh process
//
// Scenario: port/suite/long-corridor.mjs's long-corridor/10km or /100km at the given dev seed, driven by --planner: B-RULE
// (the Task 8 runs) or B-CAP (AV P2 Task 9: the hybrid serves speed caps; plan Task 9 Step 5). --unload off sets
// ego.unload: false (the T5 control); --c154 off sets ego.inletHold: false. Any change is in the build's scenario_sha256.
//
// Modes (plan Task 8 interface):
// - timing: frame and action hashing off, retainActions: false. wall_s runs from constructing the HybridEpisode to the episode's
//   end (reset included); sim_s is the world's simulated time over the same span (world ticks x 0.1 s); rtf = sim_s / wall_s
//   (the P1 footprint table's definition, port/README.md). step_ms_p50 / p95 are the planner's act(obs) + HybridEpisode.step per
//   step after reset (nearest rank). distance_km is the ego's route progress at the end. 5 repeats (R16).
// - rss: node --expose-gc; at each whole km of ego progress, global.gc(), then process.memoryUsage() and egoStateSizes(), with
//   the T5 bounds computed from the trial beside each sample (stateBounds).
// - hash: frames_sha256, actions_sha256, scenario_sha256; the actions go to <run dir>/actions.jsonl as the exact hashed lines (so
//   the file's own sha256 is actions_sha256). Also conservation_violations, ego_window_overrun, window_shift_deferred_count,
//   max_deferred_ticks (the largest window_shift.deferred_ticks, or a deferral still open at the end), seam_hold (C-154, from the
//   last exploration observation), unloaded and the unloaded share, the trips ever ahead of the ego that were unloaded (user
//   decision C-151/C-153: must be none), loaded_chunks_max and observation_incomplete_ticks.
// - replay: HybridEpisode.replay of a hash run's actions.jsonl in its own process -> frames_sha256 and the file's sha256.
//
// The parent is the harness (as m1-step-cost.mjs): it waits for a quiet host and for no foreign measurement process (ruling
// P2-T2g, exclusive guard), runs each repeat in a fresh Node process pinned with `taskset -c 2`, discards a repeat when CPU 2 was
// busy outside it, and writes one junction-result-v1 record. Mode is native when JUNCTION_NATIVE_CORE is set, JS otherwise.
// --route-chunks N is a dry run for tests: one unpinned child process, no host wait; the record is marked dry_run and
// port/measure/judge.mjs never uses it.
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { loadavg } from "node:os";
import { basename, dirname, join, resolve } from "node:path";
import { performance } from "node:perf_hooks";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import { DEFAULT_LEDGER, PIN_CPU, P2_BUDGET_MS, REPEATS, TASK_BUDGET_MS, median, percentiles, runPinnedCell, sampleCpu2 }
  from "./m1-step-cost.mjs";
import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { buildLongScenario } from "../suite/long-corridor.mjs";

export const MODES = Object.freeze(["timing", "rss", "hash", "replay"]);
export const KM_SCENARIOS = Object.freeze({ 10: "long-corridor/10km", 100: "long-corridor/100km" });
export const PLANNER = "B-RULE";
// --planner name -> module (port/planners/).
export const PLANNERS = Object.freeze({ "B-RULE": "../planners/rule.mjs", "B-CAP": "../planners/cap.mjs" });
const SELF = fileURLToPath(import.meta.url);
const ROOT = resolve(dirname(SELF), "../..");
export const DEFAULT_RUN_ROOT = join(ROOT, ".verification/av-p2/m4");
const TASK = "task-8-m4";
const STEP_S = 0.1;
const MIB = 1024 ** 2;
const sha256 = data => createHash("sha256").update(data).digest("hex");

// The run's scenario. Without --route-chunks the long-corridor template for --km; with it (dry runs), the 10 km template's
// demand and limits with routeChunks N. unload, c154, trialSeed and entryTick change only the trial options (and the hash).
export function buildM4Scenario({ km, routeChunks = null, seed, unload = true, trialSeed = null, entryTick = null, c154 = true }) {
  let scenarioId;
  if (routeChunks !== null) {
    if (!Number.isSafeInteger(routeChunks) || routeChunks < 1) throw new Error("--route-chunks must be a positive integer");
    scenarioId = `long-corridor/route-${routeChunks}`;
  } else {
    if (!KM_SCENARIOS[km]) throw new Error(`--km must be one of ${Object.keys(KM_SCENARIOS).join(", ")}`);
    scenarioId = KM_SCENARIOS[km];
  }
  const base = buildLongScenario(routeChunks === null ? scenarioId : KM_SCENARIOS[10], seed);
  const ego = { ...base.ego, ...(entryTick !== null && { entryTick }) };
  const trialOptions = { ...base.trialOptions, ...(trialSeed !== null && { seed: trialSeed }),
    ego: { ...base.trialOptions.ego, entryTick: ego.entryTick, ...(routeChunks !== null && { routeChunks }),
      ...(unload === false && { unload: false }), ...(c154 === false && { inletHold: false }) } };
  const limits = { ...base.limits };
  const build = { backend: "hybrid", trialOptions, ego, limits, scenarioSha256: sha256(canonicalJson({ trialOptions, ego, limits })) };
  return { scenarioId, build };
}

// Pending sign-off rows a run depends on (plan R9, R11; ruling P2-T5c): C-152 (the overrun check) in every ego run; C-151 (the
// demand source) and C-153 (unloading) when unloading is on; C-154 (the inlet hold) unless it is off.
export function dependsOn({ unload, c154 }) {
  return ["C-151", "C-152", "C-153", "C-154"].filter(id => (id === "C-152") || (id === "C-154" ? c154 : unload));
}

// ⌊lane length / (shortest profile length + its standstill gap)⌋ summed over the window lanes (plan Task 8, T5 (i)).
export function windowCapacity({ laneLengths, spacings }) {
  const spacing = Math.min(...spacings.map(row => row.length_m + row.gap_m));
  return laneLengths.reduce((sum, length) => sum + Math.floor(length / spacing), 0);
}

// The T5 (i) bounds for one sample, from the trial: chunk-sized state <= upstreamChunks + microChunks + mesoAheadChunks +
// extendBatch; pending_demand <= two waves (24 trips, R11/R12: one wave ahead of the tick); by_id <= the loaded meso
// sections' storage + the window's capacity + 24.
export const WAVE_TRIPS = 12;
export function stateBounds({ ego, mesoStorage, windowCapacity: capacity }) {
  const microChunks = ego.behindChunks + 1 + ego.aheadChunks;
  const chunks = ego.upstreamChunks + microChunks + ego.mesoAheadChunks + ego.extendBatch;
  const pending = 2 * WAVE_TRIPS;
  return { chunks, sections: chunks, section_info: chunks, loaded_chunks: chunks, pending_demand: pending,
    by_id: mesoStorage.reduce((sum, value) => sum + value, 0) + capacity + pending };
}

// A comparable route position for a micro row on the corridor's main lanes: chunk index first, then lane-local s.
export function routeOrder(laneChunk) {
  return row => {
    const chunk = laneChunk.get(row.lane_id);
    if (chunk === undefined) throw new Error(`${row.lane_id} is off the main lanes`);
    return chunk * 1e5 + row.s_m;
  };
}

// ---- child: one run -------------------------------------------------------------------------------------------------------

async function loadRun(options) {
  const { HybridEpisode } = await import("../hybrid-episode.mjs");
  const planners = await import(PLANNERS[options.planner]);
  if (planners.NAME !== options.planner) throw new Error(`${PLANNERS[options.planner]} is ${planners.NAME}, not ${options.planner}`);
  const scenario = buildM4Scenario(options);
  return { HybridEpisode, planners, scenario };
}

// Steps the episode to its end with the planner; an engine error ends it (EgoWindowOverrun included) and is returned, not thrown.
function drive(episode, planner, result, { onStep = () => {} } = {}) {
  let error = null;
  try {
    while (!episode.ended) {
      result = episode.step(planner.act(result.obs));
      onStep();
    }
  } catch (thrown) {
    if (thrown?.code !== "engine_error") throw thrown;
    error = thrown;
  }
  return { result, error };
}

const endOf = (episode, error) => ({ end_reason: episode.endReason, world_ticks: episode.worldTick,
  sim_s: episode.worldTick * STEP_S, distance_km: (episode.exploration?.ego.route_s_m ?? 0) / 1000,
  ...(error && { end_detail: error.message, error_name: error.cause?.name ?? error.name }) });

async function timingRun(options) {
  const { HybridEpisode, planners, scenario } = await loadRun(options);
  const planner = planners.createPlanner();
  const times = [];
  const start = performance.now();
  const episode = new HybridEpisode({ scenarioId: scenario.scenarioId, build: scenario.build, retainActions: false, hashFrames: false });
  let result = episode.reset();
  const resetMs = performance.now() - start;
  let error = null;
  try {
    while (!episode.ended) {
      const before = performance.now();
      result = episode.step(planner.act(result.obs));
      times.push(performance.now() - before);
    }
  } catch (thrown) {
    if (thrown?.code !== "engine_error") throw thrown;
    error = thrown;
  }
  const wallS = (performance.now() - start) / 1000;
  const end = endOf(episode, error);
  return { ...end, wall_s: wallS, rtf: end.sim_s / wallS, step_ms: percentiles(times), steps: times.length, reset_ms: resetMs,
    reset_world_ticks: episode.worldTick - times.length,
    timer: "rtf = world simulated seconds / wall seconds from new HybridEpisode to the episode's end (reset included, as the " +
      "P1 footprint table); step_ms: the planner's act(obs) + HybridEpisode.step per step after reset; hashing off, retainActions false",
    rss_peak_mib: process.resourceUsage().maxRSS * 1024 / MIB };
}

async function trialGeometry(build) {
  const { createExplorationTrial } = await import("../../research/exploration-corridor.mjs");
  const { generateCorridorChunk } = await import("../../research/corridor-chunks.mjs");
  const { corridorVehicleSpacing } = await import("../../research/corridor-world.mjs");
  const trial = createExplorationTrial(build.trialOptions);
  const { ego, egoRoute } = trial;
  const seed = trial.manifest.generation.seed;
  const first = trial.chunks[0].index, last = egoRoute.goalIndex + ego.aheadChunks + ego.mesoAheadChunks;
  const laneChunk = new Map(), laneLength = new Map();
  for (let index = first; index <= last; index++) {
    const { main } = generateCorridorChunk({ seed, index });
    laneChunk.set(main.entry_lane_id, index);
    laneLength.set(index, main.length_m);
  }
  // The trial's vehicle types: F10 cars and motorcycles (research/exploration-ego.mjs createWaveDemand) and the ego car.
  const spacings = ["car", "motorcycle"].map(type => ({ type, ...corridorVehicleSpacing(type) }));
  return { ego, egoRoute, laneChunk, laneLength, spacings };
}

async function rssRun(options) {
  if (typeof globalThis.gc !== "function") throw new Error("rss mode needs node --expose-gc");
  const { HybridEpisode, planners, scenario } = await loadRun(options);
  const geometry = await trialGeometry(scenario.build);
  const planner = planners.createPlanner();
  const episode = new HybridEpisode({ scenarioId: scenario.scenarioId, build: scenario.build, retainActions: false, hashFrames: false });
  const series = [];
  let nextKm = 1;
  const sample = () => {
    const exploration = episode.exploration;
    while (exploration.ego.spawned && exploration.ego.route_s_m >= nextKm * 1000) {
      globalThis.gc();
      const memory = process.memoryUsage();
      const sizes = episode.egoStateSizes();
      const mesoStorage = [...exploration.upstream.sections, ...exploration.downstream.sections].map(section => section.storage);
      const capacity = windowCapacity({ laneLengths: exploration.window_indexes.map(index => geometry.laneLength.get(index)),
        spacings: geometry.spacings });
      series.push({ km: nextKm, tick: episode.worldTick, rss_mib: memory.rss / MIB, heap_used_mib: memory.heapUsed / MIB,
        heap_total_mib: memory.heapTotal / MIB, external_mib: memory.external / MIB, sizes,
        bounds: stateBounds({ ego: geometry.ego, mesoStorage, windowCapacity: capacity }),
        bound_terms: { meso_storage: mesoStorage.reduce((sum, value) => sum + value, 0), window_capacity: capacity,
          meso_sections: mesoStorage.length, window_indexes: exploration.window_indexes } });
      nextKm++;
    }
  };
  let result = episode.reset();
  sample();
  const { error } = drive(episode, planner, result, { onStep: sample });
  return { ...endOf(episode, error), rss_series: series,
    bound_basis: { chunk_bound: "upstreamChunks + microChunks + mesoAheadChunks + extendBatch of the trial's resolved ego options",
      pending_demand: `2 waves x ${WAVE_TRIPS} trips`, by_id: "sum of meso storage over the upstream and downstream sections " +
        "loaded at the sample + window capacity (sum over window lanes of floor(lane length / min over car and motorcycle of " +
        "(length + standstill gap)), research/corridor-world.mjs corridorVehicleSpacing) + 24", spacings: geometry.spacings },
    rss_peak_mib: process.resourceUsage().maxRSS * 1024 / MIB };
}

// The hash run's per-frame accounting (Step 4a gate instruments), pure over HybridEpisode frames ({ observation, events }) so
// it can be tested on synthetic frames (review I2). `order(row)` places a micro row along the main lanes. Ever ahead: a row
// beyond the ego's centre on any frame; a network_unload that removes such a row is a gate violation (user decision
// C-151/C-153). A deferral still open at termination counts to its last observed tick (ruling P2-T5c). startEpisode() marks
// the end of reset; observation_incomplete_ticks counts only frames after it.
export function frameAccounting({ egoId, order }) {
  const everAhead = new Set();
  const unloadedAhead = [];
  let identityViolations = 0, deferredCount = 0, maxDeferred = 0, maxContinuous = 0, openDeferral = null, continuousStart = null;
  let loadedMax = 0, incomplete = 0, afterReset = false, lastTick = 0, last = null;
  return {
    startEpisode() { afterReset = true; },
    onFrame({ observation, events }) {
      const state = observation.exploration;
      lastTick = observation.tick;
      last = state;
      const ego = observation.agents.find(row => row.id === egoId);
      if (ego) {
        const at = order(ego);
        for (const row of observation.agents) if (row.id !== egoId && order(row) > at) everAhead.add(row.id);
      }
      for (const event of events) {
        if (event.type === "window_shift_deferred") {
          deferredCount++;
          openDeferral = event.tick;
          continuousStart ??= event.tick;
        } else if (event.type === "window_shift") {
          maxDeferred = Math.max(maxDeferred, event.deferred_ticks ?? 0);
          if (continuousStart !== null) maxContinuous = Math.max(maxContinuous, event.tick - continuousStart);
          openDeferral = continuousStart = null;
        } else if (event.type === "network_unload") {
          for (const id of event.removed_agent_ids) if (everAhead.has(id)) unloadedAhead.push(id);
        }
      }
      const identity = state.completed + state.upstream.pending + state.upstream.in_sections + state.downstream.pending +
        state.downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer + state.unloaded;
      if (identity !== state.requested) identityViolations++;
      loadedMax = Math.max(loadedMax, state.loaded_chunks);
      if (afterReset && state.ego.spawned && !state.ego.observation_complete) incomplete++;
    },
    finish() {
      const openTicks = openDeferral === null ? 0 : lastTick - openDeferral + 1;
      const openContinuous = continuousStart === null ? 0 : lastTick - continuousStart + 1;
      return { identity_violations: identityViolations, window_shift_deferred_count: deferredCount,
        max_deferred_ticks: Math.max(maxDeferred, openTicks), open_deferral_ticks_at_end: openTicks,
        max_continuous_deferred_ticks: Math.max(maxContinuous, openContinuous), ever_ahead_count: everAhead.size,
        unloaded_ever_ahead: unloadedAhead, loaded_chunks_max: loadedMax, observation_incomplete_ticks: incomplete,
        last_tick: lastTick, last };
    },
  };
}

async function hashRun(options) {
  const { HybridEpisode, planners, scenario } = await loadRun(options);
  const { EgoWindowOverrun } = await import("../../research/exploration-corridor.mjs");
  const geometry = await trialGeometry(scenario.build);
  const order = routeOrder(geometry.laneChunk);
  const egoId = scenario.build.ego.id;
  const book = frameAccounting({ egoId, order });
  const planner = planners.createPlanner();
  const episode = new HybridEpisode({ scenarioId: scenario.scenarioId, build: scenario.build, onFrame: frame => book.onFrame(frame) });
  let result = episode.reset();
  book.startEpisode();
  const { error } = drive(episode, planner, result);
  const counts = book.finish();
  const { last } = counts;
  const record = episode.record();
  const runDir = resolve(options.runDir);
  mkdirSync(runDir, { recursive: true });
  const actionsFile = join(runDir, "actions.jsonl");
  const text = record.actions.map(row => `${canonicalJson(row)}\n`).join("");
  writeFileSync(actionsFile, text);
  if (sha256(text) !== record.actions_sha256) throw new Error("actions.jsonl does not hash to actions_sha256");
  const requestedF10 = last.requested - (last.ego.spawned || episode.worldTick >= scenario.build.ego.entryTick ? 1 : 0);
  const overrun = error && (error.cause instanceof EgoWindowOverrun || error.cause?.name === "EgoWindowOverrun");
  return { ...endOf(episode, error), frames_sha256: record.frames_sha256, actions_sha256: record.actions_sha256,
    scenario_sha256: record.scenario_sha256, actions_file: actionsFile, actions_rows: record.actions.length,
    conservation_violations: counts.identity_violations +
      (error && /Cross-scale trip accounting differs/.test(error.message) ? 1 : 0),
    ego_window_overrun: overrun ? 1 : 0, window_shift_deferred_count: counts.window_shift_deferred_count,
    max_deferred_ticks: counts.max_deferred_ticks, open_deferral_ticks_at_end: counts.open_deferral_ticks_at_end,
    max_continuous_deferred_ticks: counts.max_continuous_deferred_ticks,
    seam_hold: { ...last.seam_hold }, unloaded: last.unloaded, requested_f10: requestedF10,
    unloaded_share: requestedF10 > 0 ? last.unloaded / requestedF10 : null, completed: last.completed,
    ever_ahead_count: counts.ever_ahead_count, unloaded_ever_ahead: counts.unloaded_ever_ahead,
    loaded_chunks_max: counts.loaded_chunks_max, observation_incomplete_ticks: counts.observation_incomplete_ticks,
    definitions: { max_deferred_ticks: "largest window_shift.deferred_ticks (ticks deferred for one requested index), or the " +
      "open deferral's ticks at termination", max_continuous_deferred_ticks: "ticks from the first window_shift_deferred " +
      "until the next window_shift, across requested-index changes (or to termination)", unloaded_share: "unloaded / " +
      "requested F10 trips (the ego excluded; user decision C-151/C-153: reported, not gated)", ever_ahead: "a micro row whose " +
      "(chunk index, s_m) along the main lanes is beyond the ego's centre on any frame", observation_incomplete_ticks:
      "frames after reset with the ego spawned and observation_complete false" },
    rss_peak_mib: process.resourceUsage().maxRSS * 1024 / MIB };
}

async function replayRun(options) {
  const { HybridEpisode } = await import("../hybrid-episode.mjs");
  const source = JSON.parse(readFileSync(options.of, "utf8"));
  const recorded = source.measurement.m4;
  const scenario = buildM4Scenario(options);
  const text = readFileSync(recorded.actions_file, "utf8");
  const actions = text.split("\n").filter(line => line.length > 0).map(line => JSON.parse(line));
  const framesSha256 = HybridEpisode.replay(scenario.scenarioId, options.seed, actions,
    { scenarioSha256: recorded.scenario_sha256, build: scenario.build });
  const actionsSha256 = sha256(text);
  return { frames_sha256: framesSha256, actions_sha256: actionsSha256, scenario_sha256: scenario.build.scenarioSha256,
    actions_rows: actions.length, of_run_id: source.run_id, of_file: options.of, actions_file: recorded.actions_file,
    matches: { frames: framesSha256 === recorded.frames_sha256, actions: actionsSha256 === recorded.actions_sha256,
      scenario: scenario.build.scenarioSha256 === recorded.scenario_sha256 },
    rss_peak_mib: process.resourceUsage().maxRSS * 1024 / MIB };
}

const RUNS = { timing: timingRun, rss: rssRun, hash: hashRun, replay: replayRun };

async function childRun(options) {
  const { out, cpu2, sibling_cpu: sibling } = await sampleCpu2(() => RUNS[options.mode](options));
  return { ...out, cpu2, ...(sibling && { sibling_cpu: sibling }) };
}

// ---- parent ---------------------------------------------------------------------------------------------------------------

function parseOptions(values) {
  const mode = values.mode;
  if (!MODES.includes(mode)) throw new Error(`--mode must be one of ${MODES.join(", ")}`);
  const intOr = (value, fallback) => (value === undefined ? fallback : Number(value));
  const offFlag = (value, name) => {
    if (value === undefined || value === "on") return true;
    if (value === "off") return false;
    throw new Error(`--${name} takes off (or on)`);
  };
  let options = { mode, planner: values.planner ?? PLANNER, seed: intOr(values.seed, 1), km: intOr(values.km, null),
    routeChunks: intOr(values["route-chunks"], null), unload: offFlag(values.unload, "unload"), c154: offFlag(values.c154, "c154"),
    trialSeed: intOr(values["trial-seed"], null), entryTick: intOr(values["entry-tick"], null), of: values.of ? resolve(values.of) : null };
  if (mode === "replay") {
    if (!options.of) throw new Error("--mode replay needs --of <hash record>");
    const source = JSON.parse(readFileSync(options.of, "utf8"));
    const p = source.parameters;
    if (p?.mode !== "hash") throw new Error(`--of ${options.of} is not an M4 hash record`);
    options = { ...options, planner: p.planner, seed: p.seed, km: p.km, routeChunks: p.route_chunks, unload: p.unload, c154: p.c154,
      trialSeed: p.trial_seed, entryTick: p.entry_tick };
  }
  if (!Object.hasOwn(PLANNERS, options.planner)) throw new Error(`--planner must be one of ${Object.keys(PLANNERS).join(", ")}`);
  if ((options.km === null) === (options.routeChunks === null)) throw new Error("give exactly one of --km and --route-chunks");
  if (!Number.isSafeInteger(options.seed) || options.seed < 0) throw new Error("--seed must be a non-negative integer");
  buildM4Scenario(options); // validates --km / --route-chunks before any wait
  return options;
}

const childArgsOf = (options, runDir) => ["--mode", options.mode, "--planner", options.planner, "--seed", String(options.seed),
  ...(options.km !== null ? ["--km", String(options.km)] : ["--route-chunks", String(options.routeChunks)]),
  ...(options.unload ? [] : ["--unload", "off"]), ...(options.c154 ? [] : ["--c154", "off"]),
  ...(options.trialSeed !== null ? ["--trial-seed", String(options.trialSeed)] : []),
  ...(options.entryTick !== null ? ["--entry-tick", String(options.entryTick)] : []),
  ...(options.of ? ["--of", options.of] : []), "--run-dir", runDir];

// Metrics per mode: finite numbers only (R18); series and hashes live in measurement.m4.
function metricsOf(mode, runs, planner) {
  const metrics = [];
  const add = (name, value, unit, source) => {
    if (typeof value === "number" && Number.isFinite(value)) metrics.push({ name, value, unit, source });
  };
  if (mode === "timing") {
    const agg = "median of the repeats";
    const med = pick => median(runs.map(pick));
    add("rtf", med(r => r.rtf), null, `${agg}; world simulated s / wall s, new HybridEpisode to the end (reset included)`);
    add("step_ms_p50", med(r => r.step_ms.p50), "ms", `${agg}; ${planner} act + HybridEpisode.step after reset, nearest rank`);
    add("step_ms_p95", med(r => r.step_ms.p95), "ms", `${agg}; ${planner} act + HybridEpisode.step after reset, nearest rank`);
    add("wall_s", med(r => r.wall_s), "s", `${agg}; new HybridEpisode to the episode's end`);
    add("sim_s", med(r => r.sim_s), "s", `${agg}; world ticks x 0.1 s`);
    add("distance_km", med(r => r.distance_km), "km", `${agg}; the ego's route progress at the end`);
    add("rss_peak_mib", med(r => r.rss_peak_mib), "MiB", `${agg}; process.resourceUsage().maxRSS`);
    return metrics;
  }
  const [run] = runs;
  add("sim_s", run.sim_s, "s", "world ticks x 0.1 s");
  add("distance_km", run.distance_km, "km", "the ego's route progress at the end");
  if (mode === "rss") {
    const lastSample = run.rss_series.at(-1);
    add("samples", run.rss_series.length, null, "whole-km samples (global.gc() then process.memoryUsage())");
    add("rss_mib_last", lastSample?.rss_mib, "MiB", "process.memoryUsage().rss after global.gc() at the last whole km");
    add("heap_used_mib_last", lastSample?.heap_used_mib, "MiB", "process.memoryUsage().heapUsed after global.gc() at the last whole km");
    add("rss_peak_mib", run.rss_peak_mib, "MiB", "process.resourceUsage().maxRSS");
  } else if (mode === "hash") {
    for (const name of ["conservation_violations", "ego_window_overrun", "window_shift_deferred_count", "max_deferred_ticks",
      "max_continuous_deferred_ticks", "unloaded", "requested_f10", "unloaded_share", "loaded_chunks_max",
      "observation_incomplete_ticks", "ever_ahead_count"]) add(name, run[name], null, `measurement.m4.${name}`);
    add("seam_hold_max_ticks", run.seam_hold.max_ticks, "ticks", "C-154: the last exploration observation's seam_hold.max_ticks");
    add("seam_hold_total_ticks", run.seam_hold.total_ticks, "ticks", "C-154: seam_hold.total_ticks");
    add("unloaded_ever_ahead", run.unloaded_ever_ahead.length, null, "unloaded trips that were ever ahead of the ego");
  } else if (mode === "replay") {
    add("frames_match", run.matches.frames ? 1 : 0, null, "replayed frames_sha256 equals the hash run's");
    add("actions_match", run.matches.actions ? 1 : 0, null, "sha256 of actions.jsonl equals the hash run's actions_sha256");
  }
  return metrics;
}

async function harness(values) {
  const { buildMeasureRecord, snapshotProvenance, waitForQuietHost } = await import("./record.mjs");
  if (!values.out) throw new Error("--out is required");
  const options = parseOptions(values);
  const out = resolve(values.out);
  const name = basename(out).replace(/\.json$/, "");
  const runDir = resolve(values["run-dir"] ?? join(DEFAULT_RUN_ROOT, name));
  const dryRun = options.routeChunks !== null;
  const backend = process.env.JUNCTION_NATIVE_CORE ? "native" : "js";
  const repeats = options.mode === "timing" ? Number(values.repeats ?? (dryRun ? 1 : REPEATS)) : 1;
  if (!Number.isSafeInteger(repeats) || repeats < 1) throw new Error("--repeats must be a positive integer");
  const { scenarioId, build } = buildM4Scenario(options);
  const ledgerPath = resolve(values.ledger ?? DEFAULT_LEDGER);
  const startedAt = new Date();
  const loadStart = loadavg();
  const governor = (() => {
    try {
      return readFileSync(`/sys/devices/system/cpu/cpu${PIN_CPU}/cpufreq/scaling_governor`, "utf8").trim();
    } catch {
      return null;
    }
  })();
  const parameters = { scenario_id: scenarioId, km: options.km, route_chunks: options.routeChunks, mode: options.mode,
    planner: options.planner, unload: options.unload, c154: options.c154, seed: options.seed, trial_seed: options.trialSeed,
    entry_tick: options.entryTick, backend, repeats, pin_cpu: dryRun ? null : PIN_CPU, ...(options.of && { of: options.of }) };
  const measurement = { mode: options.mode, backend, governor, depends_on: dependsOn(options),
    budget: { task: TASK, task_budget_ms: TASK_BUDGET_MS, p2_budget_ms: P2_BUDGET_MS }, load_series: [], repeats: [],
    discarded: [], waited_ms: 0, discarded_ms: 0,
    scenario: { scenario_id: scenarioId, scenario_sha256: build.scenarioSha256, trial_options: build.trialOptions, ego: build.ego,
      limits: build.limits }, run_dir: runDir };
  const childArgs = childArgsOf(options, runDir);
  const nodeArgs = options.mode === "rss" ? ["--expose-gc"] : [];
  let result;
  if (dryRun) {
    // Dry run: unpinned child processes, no host wait, no guard; the record says so (buildMeasureRecord dryRun).
    const runs = [];
    for (let repeat = 1; repeat <= repeats; repeat++) {
      const loads = loadavg();
      const child = spawnSync(process.execPath, [...nodeArgs, SELF, "--child", ...childArgs], { encoding: "utf8", env: process.env,
        maxBuffer: 256 * MIB });
      if (child.status !== 0) throw new Error(`dry-run child exited ${child.status}: ${child.stderr.trim().split("\n").slice(-5).join(" | ")}`);
      runs.push({ ...JSON.parse(child.stdout), repeat, loadavg_at_start: loads });
    }
    result = { status: "done", error: null, runs, discarded: [] };
  } else {
    result = await runPinnedCell({ script: SELF, childArgs, task: TASK, cell: `m4/${name}`, ledgerPath, repeats, measurement,
      waitForQuietHost, exclusive: true, nodeArgs });
  }
  const { status, error, runs } = result;
  measurement.repeats = options.mode === "timing" ? runs : runs.map(({ rss_series: _series, ...rest }) => rest);
  measurement.discarded = result.discarded;
  if (result.blocked) measurement.blocked = result.blocked;
  const metrics = status === "done" ? metricsOf(options.mode, runs, options.planner) : [];
  if (status === "done" && options.mode !== "timing") {
    const { cpu2: _cpu2, sibling_cpu: _sibling, ...m4 } = runs[0];
    measurement.m4 = m4;
  }
  const provenanceAtRecord = await snapshotProvenance();
  const variant = `${options.planner === PLANNER ? "" : `/${options.planner}`}${options.unload ? "" : "/unload-off"}${options.c154 ? "" : "/c154-off"}` +
    `${options.trialSeed !== null ? `/trial-seed-${options.trialSeed}` : ""}${options.entryTick !== null ? `/entry-${options.entryTick}` : ""}`;
  const distance = options.km !== null ? `${options.km}km` : `route-${options.routeChunks}`;
  const record = buildMeasureRecord({
    experimentId: "av-port-p2/m4-long-run", runId: `m4/${distance}/${options.mode}/${backend}${variant}/${name}`,
    entry: "port/measure/m4-long-run.mjs", parameters, seed: options.seed, status, error, startedAt, endedAt: new Date(), metrics,
    measurement: { ...measurement, loadavg_start: loadStart, loadavg_end: loadavg() }, provenanceAtRecord, dryRun,
  });
  mkdirSync(dirname(out), { recursive: true });
  writeFileSync(out, `${JSON.stringify(record, null, 2)}\n`);
  return record;
}

const CLI = { km: { type: "string" }, "route-chunks": { type: "string" }, mode: { type: "string" }, planner: { type: "string" },
  unload: { type: "string" }, c154: { type: "string" }, seed: { type: "string" }, "trial-seed": { type: "string" },
  "entry-tick": { type: "string" }, out: { type: "string" }, of: { type: "string" }, repeats: { type: "string" },
  "run-dir": { type: "string" }, ledger: { type: "string" }, child: { type: "boolean" } };

if (import.meta.main) {
  const { values } = parseArgs({ options: CLI });
  try {
    if (values.child) {
      const options = parseOptions(values);
      process.stdout.write(`${JSON.stringify(await childRun({ ...options, runDir: values["run-dir"] }))}\n`);
    } else {
      const record = await harness(values);
      process.stdout.write(`${record.status}${record.error ? ` ${record.error}` : ""} ${values.out}\n`);
      if (record.status !== "done") process.exitCode = 2;
    }
  } catch (error) {
    process.stderr.write(`${error.stack ?? error.message}\n`);
    process.exitCode = 1;
  }
}
