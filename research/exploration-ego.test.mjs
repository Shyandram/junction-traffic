// AV port P2 Tasks 3–5: ego trial, F10 wave demand, the open-ended run (plan R1, R3, R10, R11, R12), the
// ego-following window, strand guard and overrun (R4–R7), and extension ahead and unloading behind (R8, R9, R12).
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test, { before } from "node:test";

import { CHUNK_INDEX_LIMIT, generateCorridorChunk } from "./corridor-chunks.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { createExplorationTrial, EgoWindowOverrun, EXTENSION_CHUNK_LIMIT, HybridCorridorWorld, InvalidExplorationAction }
  from "./exploration-corridor.mjs";
import { createWaveDemand, demandSourceSection, egoOverrunCheck, egoWindowCheck, followInletHold, routeLength, unloadPolicy,
  windowMargins }
  from "./exploration-ego.mjs";
import { selectWindow } from "./exploration-window.mjs";
import { MesoNetwork } from "./meso-network.mjs";

const sha256 = text => createHash("sha256").update(text).digest("hex");

// entryTick, routeChunks and timeLimitTicks have no default, so every call names them.
function egoTrialForTest(ego, options = {}) {
  return createExplorationTrial({ ...options, ego });
}

function identity(state) {
  return state.completed + state.upstream.pending + state.upstream.in_sections + state.downstream.pending +
    state.downstream.in_sections + state.micro_active + state.micro_pending + state.in_transfer + state.unloaded;
}

const egoEvent = event => event.agent_id === "ego" &&
  (event.type === "scale_transfer" || event.type === "network_exit" || event.type === "network_arrival");

const TEN_KM = Object.freeze({ entryTick: 800, routeChunks: 25, timeLimitTicks: 18_000 });
const SHORT = Object.freeze({ entryTick: 800, routeChunks: 3, timeLimitTicks: 6000 });
// 25 km (plan Task 5): 63 chunks of about 400 m; 30,000 ticks is above 25.2 km at 12 m/s from either entry tick.
const LONG = Object.freeze({ routeChunks: 63, timeLimitTicks: 30_000 });
const followed = event => event.type === "window_shift" || event.type === "window_shift_deferred";
const growth = event => event.type === "network_extend" || event.type === "network_unload";
const inbound = event => event.type === "scale_transfer" && event.direction === "meso_to_micro";

// The main lane of a generated chunk; a window's lanes are its chunks' main lanes (no merge in ego mode).
const laneIds = new Map();
function mainLane(index, seed = 47) {
  const key = `${seed}:${index}`;
  if (!laneIds.has(key)) laneIds.set(key, generateCorridorChunk({ seed, index }).main.entry_lane_id);
  return laneIds.get(key);
}

function settle(run) {
  try {
    return { ...run(), error: null };
  } catch (error) {
    return { error };
  }
}

// Rulings P2-T3a/P2-T4a: with extension ahead (Task 5, R8) the shared 10 km run goes from reset to the goal. It also
// hashes every step result for the determinism test.
function runFollow() {
  const trial = egoTrialForTest(TEN_KM);
  const world = new HybridCorridorWorld();
  const reset = world.reset(trial);
  const trace = createHash("sha256");
  const ticks = [];
  let decisionChunk = null;
  let result;
  while (!world.done) {
    result = world.step();
    trace.update(JSON.stringify(result));
    const { observation, events } = result;
    const state = observation.exploration;
    ticks.push({ tick: observation.tick, state, decisionChunk, egoLaneId: observation.agents.find(agent => agent.id === "ego")?.lane_id,
      events: events.filter(event => followed(event) || egoEvent(event) || growth(event) || inbound(event)),
      egoRowRouteS: world.egoRow()?.route_s_m ?? null, sceneRevision: observation.scene_revision,
      sceneUpdate: result.scene_update && { scene_revision: result.scene_update.scene_revision,
        indexes: result.scene_update.manifest.generation.indexes, lanes: result.scene_update.map.lanes.map(lane => lane.id) } });
    decisionChunk = state.ego.chunk_index;
  }
  const scene = world.getScene();
  return { trial, reset, ticks, last: result, traceSha256: trace.digest("hex"),
    scene: { scene_revision: scene.scene_revision, indexes: scene.manifest.generation.indexes } };
}

function traceOf(trial) {
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const trace = createHash("sha256");
  while (!world.done) trace.update(JSON.stringify(world.step()));
  return trace.digest("hex");
}

// R9, C-153: the 10 km run with the closure on. Every event is kept (as JSON) so the removed ids can be searched.
function runUnload() {
  const world = new HybridCorridorWorld();
  world.reset(egoTrialForTest(TEN_KM, { closure: true }));
  const ticks = [];
  while (!world.done) {
    const { observation, events } = world.step();
    ticks.push({ tick: observation.tick, state: observation.exploration, agentIds: observation.agents.map(agent => agent.id),
      events: events.map(event => ({ type: event.type, event, json: JSON.stringify(event) })) });
  }
  return { ticks };
}

// The 25 km runs (plan Task 5, m13): one per purpose, never shared. Each tick keeps the ego's state, the counters, the
// transfers into micro and, for the worst case, the micro rows on the main lanes.
function runLong(entryTick, { agents = false } = {}) {
  const trial = egoTrialForTest({ ...LONG, entryTick });
  const world = new HybridCorridorWorld();
  world.reset(trial);
  // Review I1: which F10 trips were ever active in micro, and which were ever ahead of the ego's centre along the main
  // lanes (lane start offsets from the first loaded chunk to the cap).
  const startOf = new Map();
  let offset = 0;
  for (let index = trial.chunks[0].index; index <= trial.egoRoute.goalIndex + trial.ego.aheadChunks + trial.ego.mesoAheadChunks; index++) {
    startOf.set(mainLane(index), offset);
    offset += generateCorridorChunk({ seed: 47, index }).main.length_m;
  }
  const routeS = row => {
    assert.ok(startOf.has(row.lane_id), `${row.id} on ${row.lane_id}, off the main lanes`);
    return startOf.get(row.lane_id) + row.s_m;
  };
  const everMicro = new Set();
  const everAhead = new Set();
  const ticks = [];
  while (!world.done) {
    const { observation, events } = world.step();
    const egoRow = observation.agents.find(row => row.id === "ego");
    for (const row of observation.agents) {
      if (row.id === "ego") continue;
      everMicro.add(row.id);
      if (egoRow && routeS(row) > routeS(egoRow)) everAhead.add(row.id);
    }
    const { ego, requested, unloaded, loaded_chunks, window_indexes } = observation.exploration;
    ticks.push({ tick: observation.tick, ego, requested, unloaded, loaded_chunks, windowStart: window_indexes[0],
      completed: observation.exploration.completed, sizes: world.egoStateSizes(),
      toMicro: events.filter(inbound), arrivals: events.filter(event => event.type === "network_arrival").map(event => event.agent_id),
      shifted: events.some(event => event.type === "window_shift"),
      removed: events.filter(event => event.type === "network_unload").flatMap(event => event.removed_agent_ids),
      ...(agents ? { agents: observation.agents.map(({ id, lane_id, s_m, length_m, velocity_mps }) => ({ id, lane_id, s_m, length_m, velocity_mps })) } : {}) });
  }
  return { trial, ticks, everMicro, everAhead };
}

// C-152: with followWindow false the window stays at reset, so the ego runs to its exit and the step-start check ends it.
// The meso and micro step methods are wrapped for this run only, so the throwing step's calls can be read (review I1).
function runOverrun() {
  const calls = [];
  const wrapped = [[MesoNetwork.prototype, "meso"], [CorridorWorld.prototype, "micro"]].map(([prototype, label]) => {
    const original = prototype.step;
    prototype.step = function step(...args) {
      calls.push(label);
      return original.apply(this, args);
    };
    return [prototype, original];
  });
  try {
    const world = new HybridCorridorWorld();
    world.reset(egoTrialForTest({ ...TEN_KM, followWindow: false }));
    const ticks = [];
    let stepsWithCalls = 0;
    for (let step = 0; step < TEN_KM.timeLimitTicks; step++) {
      calls.length = 0;
      let result;
      try {
        result = world.step();
      } catch (error) {
        const overrunCalls = [...calls];
        const egoRow = world.egoRow();
        let next = null;
        try {
          world.step();
        } catch (later) {
          next = later;
        }
        return { ticks, overrun: error, overrunCalls, stepsWithCalls, egoRow, next };
      }
      if (calls.includes("meso") && calls.includes("micro")) stepsWithCalls++;
      const { observation, events } = result;
      const agent = observation.agents.find(row => row.id === "ego");
      ticks.push({ tick: observation.tick, ego: observation.exploration.ego, speed: agent ? Math.hypot(...agent.velocity_mps) : null,
        egoTransfer: events.some(event => event.type === "scale_transfer" && event.agent_id === "ego") });
    }
    throw new Error("The ego never overran the fixed window");
  } finally {
    for (const [prototype, original] of wrapped) prototype.step = original;
  }
}

// m13: every 10 km assertion in this file reads one run of each kind, computed once.
let follow;
let overrun;
let unloadRun;
let nominal;
let worst;
before(() => {
  follow = settle(runFollow);
  overrun = settle(runOverrun);
  unloadRun = settle(runUnload);
  // Nominal: entry 800 (the low end of the port's [800, 1500], Task 7), after all of wave 0 is requested.
  nominal = settle(() => runLong(800));
  // Worst case (C-151): entry 1, before the first wave-0 request (tick 4 for seed 47), so the ego runs free.
  worst = settle(() => runLong(1, { agents: true }));
});

test("wave demand matches the default trial for waves 0..7", () => {
  assert.deepEqual(createWaveDemand({ seed: 47, fromWave: 0, toWave: 8 }), createExplorationTrial().demand);
  assert.deepEqual(createWaveDemand({ seed: 5, fromWave: 0, toWave: 8 }), createExplorationTrial({ seed: 5 }).demand);
  assert.deepEqual(createWaveDemand({ seed: 47, fromWave: 3, toWave: 5 }), createExplorationTrial().demand.slice(36, 60));
});

test("wave demand is pinned", () => {
  // Recorded under Node v24.22.3 from a scratch copy of exploration-corridor.mjs:157-162 before createWaveDemand
  // existed (waves 0-239, 2880 trips). Core-independent plumbing (plan Global Constraints: determinism).
  const demand = createWaveDemand({ seed: 47, fromWave: 0, toWave: 240 });
  assert.equal(demand.length, 2880);
  assert.equal(sha256(JSON.stringify(demand)), "574c80c2b4b0ca1fd19fd6748d5eb7e3beb26766b3025b77e47ca8b4218c4d09");
});

test("ego mode rejects scheduled moves, extensions, merge and ltm", () => {
  const ego = { entryTick: 800, routeChunks: 25, timeLimitTicks: 18_000 };
  assert.throws(() => egoTrialForTest(ego, { windowMoves: [{ tick: 10, micro_from: 1 }] }), /windowMoves/);
  assert.throws(() => egoTrialForTest(ego, { extensions: [{ tick: 10, chunks: 2 }] }), /extensions/);
  assert.throws(() => egoTrialForTest(ego, { mergeIndex: 1 }), /mergeIndex/);
  assert.throws(() => egoTrialForTest(ego, { mesoModel: "ltm" }), /mesoModel/);
});

test("entryTick, routeChunks and timeLimitTicks have no default in ego mode", () => {
  assert.throws(() => egoTrialForTest({ routeChunks: 25, timeLimitTicks: 18_000 }),
    error => error instanceof InvalidExplorationAction && /entryTick/.test(error.message));
  assert.throws(() => egoTrialForTest({ entryTick: 800, timeLimitTicks: 18_000 }),
    error => error instanceof InvalidExplorationAction && /routeChunks/.test(error.message));
  assert.throws(() => egoTrialForTest({ entryTick: 800, routeChunks: 25 }),
    error => error instanceof InvalidExplorationAction && /timeLimitTicks/.test(error.message));
});

test("a route past CHUNK_INDEX_LIMIT is rejected at reset", () => {
  assert.throws(() => {
    const trial = egoTrialForTest({ entryChunk: 999_990, routeChunks: 25, entryTick: 800, timeLimitTicks: 18_000 });
    new HybridCorridorWorld().reset(trial);
  }, /CHUNK_INDEX_LIMIT/);
  // The last route chunk + aheadChunks + mesoAheadChunks may equal the limit.
  const entryChunk = CHUNK_INDEX_LIMIT - 24 - 4;
  const trial = egoTrialForTest({ entryChunk, routeChunks: 25, entryTick: 800, timeLimitTicks: 18_000 });
  assert.equal(trial.chunks.at(-1).index, entryChunk + 5);
});

test("duration is the time limit", () => {
  const trial = egoTrialForTest({ entryTick: 800, routeChunks: 25, timeLimitTicks: 18_000 });
  assert.equal(trial.manifest.duration_ticks, 18_000);
  assert.equal(trial.manifest.generation.ego.timeLimitTicks, 18_000);
  assert.equal(trial.restrictions, null, "closure defaults to false in ego mode");
  // from = entryChunk − upstreamChunks, microFrom = entryChunk, 2 + (1 + 1 + 2) + 2 chunks (R2).
  assert.deepEqual(trial.manifest.generation.indexes, [-2, -1, 0, 1, 2, 3, 4, 5]);
  assert.deepEqual(trial.manifest.generation.micro_indexes, [0, 1, 2, 3]);
  assert.deepEqual(trial.manifest.generation.ego, { id: "ego", entryTick: 800, entryChunk: 0, routeChunks: 25, desiredMps: 13,
    behindChunks: 1, aheadChunks: 2, upstreamChunks: 2, mesoAheadChunks: 2, extendBatch: 4, timeLimitTicks: 18_000, radiusM: 100,
    followWindow: true, unload: true, preload: false, detectorEvery: 5, binTicks: 3000 });
});

// Rulings P2-T3a/P2-T4a: the shared 10 km run goes from spawn to the goal now that extension ahead exists (Task 5).
test("the ego enters micro and never meso", () => {
  assert.equal(follow.error, null);
  const { reset, ticks, trial } = follow;
  assert.deepEqual(reset.exploration.ego, { id: "ego", spawned: false, lane_id: null,
    chunk_index: null, route_s_m: null, remaining_route_m: null, rear_margin_m: null, front_margin_m: null,
    observation_complete: null, goal_reached: false });
  let spawnTick = null;
  let previousRouteS = -Infinity;
  for (const { tick, state, egoLaneId, events, egoRowRouteS } of ticks) {
    assert.equal(state.requested, identity(state), `identity at tick ${tick}`);
    assert.equal(state.requested >= (tick >= 800 ? 1 : 0), true);
    assert.equal(events.some(egoEvent), false, `ego event at tick ${tick}`);
    const present = egoLaneId !== undefined;
    if (spawnTick === null && present) spawnTick = tick;
    if (spawnTick === null) {
      assert.equal(state.ego.spawned, false);
      assert.equal(egoRowRouteS, null);
      assert.ok(tick < 800 + 600, "the ego spawns within 600 ticks of its entry tick");
      continue;
    }
    assert.ok(present, `ego in observation.agents at tick ${tick}`);
    assert.equal(state.ego.spawned, true);
    assert.ok(state.ego.route_s_m >= previousRouteS);
    previousRouteS = state.ego.route_s_m;
    assert.equal(egoRowRouteS, state.ego.route_s_m);
  }
  assert.ok(spawnTick >= 800);
  // Spawn to goal: the run ends at the goal of the 10 km route, not at its time limit.
  const final = ticks.at(-1);
  assert.equal(final.state.ego.goal_reached, true);
  assert.ok(final.tick < TEN_KM.timeLimitTicks);
  assert.ok(final.state.ego.route_s_m >= routeLength(47, 0, TEN_KM.routeChunks));
  assert.equal(final.state.ego.chunk_index >= trial.egoRoute.goalIndex, true);
});

test("the window follows the ego over 10 km", () => {
  assert.equal(follow.error, null);
  const { trial, ticks } = follow;
  const shifts = [];
  const deferredIndexes = new Set();
  for (const { tick, state, decisionChunk, egoLaneId, events } of ticks) {
    for (const event of events.filter(followed)) {
      if (event.type === "window_shift_deferred") {
        assert.equal(event.reason, "seam_occupied", `deferral reason at tick ${tick}`);
        assert.ok(!deferredIndexes.has(event.requested_index), "one deferral event per request");
        deferredIndexes.add(event.requested_index);
        continue;
      }
      // R4: the window starts behindChunks (1) behind the ego's chunk at the decision tick.
      assert.equal(event.to_indexes[0], decisionChunk - 1, `window_shift at tick ${tick}`);
      assert.ok(Number.isSafeInteger(event.deferred_ticks) && event.deferred_ticks >= 0);
      assert.equal(event.deferred_ticks > 0, deferredIndexes.has(event.to_indexes[0]));
      shifts.push(event);
    }
    if (!state.ego.spawned) continue;
    // The trial changes with extension and unloading, so the window's lanes are its chunks' main lanes.
    assert.ok(state.window_indexes.map(index => mainLane(index)).includes(egoLaneId), `ego lane in the window at tick ${tick}`);
    assert.equal(state.ego.lane_id, egoLaneId);
    assert.ok(state.window_indexes.includes(state.ego.chunk_index), `ego chunk in window_indexes at tick ${tick}`);
  }
  // Every tick until the goal: the window moved once per chunk the ego entered after chunk 1, to the goal chunk − 1.
  assert.equal(ticks.at(-1).state.ego.goal_reached, true);
  assert.ok(shifts.length > 1, "more than one window shift");
  assert.equal(shifts.length, trial.egoRoute.goalIndex - 1);
  assert.equal(ticks.at(-1).state.window_indexes[0], trial.egoRoute.goalIndex - 1);
});

// R8: the window front always has mesoAheadChunks meso chunks beyond it until the cap g + aheadChunks + mesoAheadChunks,
// and no extension passes the cap. The loaded indexes are tracked from reset through network_extend and network_unload.
test("extension keeps two meso chunks ahead", () => {
  assert.equal(follow.error, null);
  const { trial, ticks } = follow;
  const { aheadChunks, mesoAheadChunks, extendBatch } = trial.ego;
  const cap = trial.egoRoute.goalIndex + aheadChunks + mesoAheadChunks;
  const loaded = [...trial.manifest.generation.indexes];
  const extensions = [];
  let revision = 0;
  assert.equal(follow.reset.scene_revision, 0);
  for (const { tick, state, events, sceneRevision, sceneUpdate } of ticks) {
    for (const event of events.filter(growth)) {
      if (event.type === "network_extend") {
        extensions.push(event);
        assert.equal(event.previous_end_index, loaded.at(-1));
        assert.deepEqual(event.added_indexes, Array.from({ length: event.added_indexes.length }, (_, at) => loaded.at(-1) + at + 1));
        assert.ok(event.added_indexes.length <= extendBatch);
        loaded.push(...event.added_indexes);
        assert.ok(loaded.at(-1) <= cap, `extension past the cap at tick ${tick}`);
      } else {
        assert.deepEqual(event.removed_indexes, loaded.slice(0, event.removed_indexes.length));
        loaded.splice(0, event.removed_indexes.length);
      }
    }
    // R8, R9: each change raises the scene revision; scene_update carries the scene after all of the step's changes.
    const changes = events.filter(growth);
    for (const event of changes) assert.equal(event.scene_revision, ++revision);
    assert.equal(sceneRevision, revision, `scene_revision at tick ${tick}`);
    if (changes.length) {
      assert.equal(sceneUpdate?.scene_revision, revision);
      assert.deepEqual(sceneUpdate.indexes, loaded);
      // The scene map holds the lanes of exactly the loaded chunks (lane ids are chunk:<seed>:<index>:…).
      assert.deepEqual([...new Set(sceneUpdate.lanes.map(id => Number(id.split(":")[2])))], loaded);
    } else assert.equal(sceneUpdate, undefined);
    assert.equal(state.loaded_chunks, loaded.length, `loaded_chunks at tick ${tick}`);
    const beyond = loaded.at(-1) - state.window_indexes.at(-1);
    assert.ok(beyond >= mesoAheadChunks || loaded.at(-1) === cap, `${beyond} chunks beyond the window front at tick ${tick}`);
  }
  assert.ok(extensions.length > 1);
  assert.equal(loaded.at(-1), cap, "the run reaches the cap");
  assert.deepEqual(follow.scene, { scene_revision: revision, indexes: loaded });
});

// R9, C-153: unloading removes the queued and pending trips of the dropped chunks once, counts them in unloaded, and
// the conservation identity (with + unloaded) holds on every tick (Task 3 carry m3: unloaded > 0 on such a run). This run
// never meets pending rows at a dropped section; the burst test below covers that half (review m2).
test("C-153 unload: removes queued and pending trips once and keeps the identity", t => {
  assert.equal(unloadRun.error, null);
  const { ticks } = unloadRun;
  const removedAt = new Map();
  let removed = 0;
  let unloads = 0;
  let revision = null;
  for (const { tick, state, agentIds, events } of ticks) {
    assert.equal(state.requested, identity(state), `identity at tick ${tick}`);
    for (const { type, event, json } of events) {
      for (const [id] of removedAt) assert.ok(!json.includes(`"${id}"`), `${id} appears in ${type} at tick ${tick} after its unload`);
      if (type !== "network_unload") continue;
      unloads++;
      assert.deepEqual(Object.keys(event).sort(), ["decision_tick", "removed_agent_ids", "removed_indexes", "scene_revision", "tick", "type"]);
      assert.ok(event.removed_indexes.length >= 1);
      assert.ok(revision === null || event.scene_revision > revision);
      revision = event.scene_revision;
      for (const id of event.removed_agent_ids) {
        assert.ok(!removedAt.has(id), `${id} removed twice`);
        assert.match(id, /^trip-/);
        removedAt.set(id, tick);
      }
      removed += event.removed_agent_ids.length;
    }
    for (const id of agentIds) assert.ok(!removedAt.has(id), `${id} is back in micro at tick ${tick}`);
    assert.equal(state.unloaded, removed, `unloaded at tick ${tick}`);
  }
  assert.ok(unloads > 1);
  assert.ok(removed > 0, "the run unloads some trips");
  assert.equal(ticks.at(-1).state.ego.goal_reached, true);
  t.diagnostic(`10 km closure on: ${unloads} unloads, ${removed} trips removed of ${ticks.at(-1).state.requested - 1} requested`);
});

test("C-153 unload: unloadPolicy keeps upstreamChunks behind the window", () => {
  assert.equal(unloadPolicy({ upstreamCount: 3, upstreamChunks: 2, unload: true }), 1);
  assert.equal(unloadPolicy({ upstreamCount: 5, upstreamChunks: 2, unload: true }), 3);
  assert.equal(unloadPolicy({ upstreamCount: 2, upstreamChunks: 2, unload: true }), 0);
  assert.equal(unloadPolicy({ upstreamCount: 1, upstreamChunks: 2, unload: true }), 0);
  assert.equal(unloadPolicy({ upstreamCount: 5, upstreamChunks: 2, unload: false }), 0);
});

// What the sanity bound was for (plan Task 5): the C-151 source must not feed the chunk about to unload. A trip enters
// next to the window, so the first shift after its request keeps its chunk (upstreamChunks 2); none is unloaded before
// the second shift. And at least one trip requested after the ego's spawn enters micro behind the ego.
test("C-153 unload: no F10 trip is unloaded before the second shift after its request", t => {
  assert.equal(nominal.error, null);
  const { ticks } = nominal;
  const final = ticks.at(-1);
  assert.equal(final.ego.goal_reached, true);
  const requestedAt = new Map();
  const shiftsSince = new Map();
  let removed = 0;
  for (const row of ticks) {
    // A shift and its unload share a step (the unload counts that shift); the step's arrivals come after both.
    if (row.shifted) for (const [id, count] of shiftsSince) shiftsSince.set(id, count + 1);
    for (const id of row.removed) {
      assert.ok(requestedAt.has(id), `${id} unloaded before its request`);
      assert.ok(shiftsSince.get(id) >= 2, `${id} requested at tick ${requestedAt.get(id)} unloaded at tick ${row.tick} after ` +
        `${shiftsSince.get(id)} shift(s)`);
      removed++;
    }
    for (const id of row.arrivals) {
      requestedAt.set(id, row.tick);
      shiftsSince.set(id, 0);
    }
  }
  assert.equal(removed, final.unloaded);
  assert.ok(removed > 0);
  const spawnTick = ticks.find(row => row.ego.spawned).tick;
  const behind = ticks.filter(row => row.ego.spawned && row.toMicro.some(event => event.request_tick > spawnTick));
  assert.ok(behind.length > 0, "a trip requested after the ego's spawn enters micro");
  t.diagnostic(`nominal 25 km (entry 800): unloaded ${final.unloaded} / ${final.requested - 1} F10 trips = ` +
    `${(final.unloaded / (final.requested - 1)).toFixed(4)}; ${behind.length} ticks with a post-spawn trip entering micro`);
});

// Ruling P2-T5a (review I1): unloading takes only trips behind the ego. No unloaded trip was ever ahead of the ego's
// centre on any tick, in either 25 km run; most were never active in micro at all (lost in the upstream meso).
// User decision C-151/C-153 (2026-11-30) and ruling P2-T8a: unloading behind the ego is accepted; this never-ahead invariant
// replaces the former ≤ 0.25 unloaded-share todo, and the share (requested F10 trips, ego excluded) is reported, not gated.
test("C-153 unload: no unloaded trip was ever ahead of the ego", t => {
  for (const [name, run] of [["nominal", nominal], ["worst case", worst]]) {
    assert.equal(run.error, null);
    const removed = run.ticks.flatMap(row => row.removed);
    assert.equal(removed.length, run.ticks.at(-1).unloaded);
    // The free ego of the worst case never has a trip ahead of it; the nominal ego has wave 0 ahead.
    assert.ok(removed.length > 0 && (name === "worst case" || run.everAhead.size > 0), name);
    assert.deepEqual(removed.filter(id => run.everAhead.has(id)), [], `${name}: unloaded trips that were ahead of the ego`);
    const inMicro = removed.filter(id => run.everMicro.has(id)).length;
    const requested = run.ticks.at(-1).requested - 1;
    assert.ok(requested > 0 && removed.length <= requested);
    t.diagnostic(`${name}: unloaded share ${removed.length} / ${requested} F10 trips = ${(removed.length / requested).toFixed(4)} ` +
      "(reported, not gated: user decision C-151/C-153)");
    t.diagnostic(`${name}: ${removed.length} unloaded, ${inMicro} of them ever active in micro, ` +
      `${removed.length - inMicro} lost in the upstream meso; ${run.everAhead.size} trips were ever ahead of the ego`);
  }
});

// Review m1: a shift can migrate a micro platoon into the upstream meso above its storage, and an unload in the same step
// must restore that section (restoreMeso with migrated: true). A 3 m/s ego and a 60-trip burst at tick 810 pack chunk 1
// with more than its 50 slots when the window leaves it.
test("C-153 unload: a kept section holding a migrated queue above its storage is restored", () => {
  const trial = egoTrialForTest({ entryTick: 800, routeChunks: 5, timeLimitTicks: 40_000, desiredMps: 3 });
  const burst = Array.from({ length: 60 }, (_, at) => ({ id: `trip-burst-${at}`, type: at % 2 ? "car" : "motorcycle", request_tick: 810,
    desired_mps: 12 }));
  const demand = [...trial.demand, ...burst].sort((a, b) => a.request_tick - b.request_tick || a.id.localeCompare(b.id, "en"));
  const world = new HybridCorridorWorld();
  world.reset({ ...trial, demand });
  let over = 0;
  let observation;
  while (!world.done) {
    let events;
    ({ observation, events } = world.step());
    const state = observation.exploration;
    assert.equal(state.requested, identity(state), `identity at tick ${observation.tick}`);
    if (events.some(event => event.type === "network_unload") && state.upstream.sections.some(row => row.occupancy > row.storage)) over++;
  }
  assert.ok(over > 0, "an unload step kept a section above its storage");
  assert.equal(observation.exploration.ego.goal_reached, true);
});

// R9: trips pending at a dropped section leave with it. A burst of 70 trips requested on one tick at the C-151 source
// (chunk −1 while the window is [0, 3]) overfills its 50-trip storage; chunk −1 is unloaded at the second shift.
test("C-153 unload: trips pending at a dropped section are removed with it", () => {
  const trial = egoTrialForTest(TEN_KM);
  const burst = Array.from({ length: 70 }, (_, at) => ({ id: `trip-burst-${at}`, type: "car", request_tick: 1300, desired_mps: 12 }));
  const demand = [...trial.demand, ...burst].sort((a, b) => a.request_tick - b.request_tick || a.id.localeCompare(b.id, "en"));
  const world = new HybridCorridorWorld();
  world.reset({ ...trial, demand });
  const burstLane = mainLane(-1);
  let previous;
  let unload = null;
  while (!world.done && !unload) {
    const { observation, events } = world.step();
    const state = observation.exploration;
    assert.equal(state.requested, identity(state), `identity at tick ${observation.tick}`);
    unload = events.find(row => row.type === "network_unload" && row.removed_indexes.includes(-1)) ?? null;
    if (!unload) previous = state;
  }
  // The unload runs at step start, so it removes chunk −1's queue and pending rows as last observed. The burst section
  // is the only one with pending rows then (the source moved to chunk 0 at the first shift).
  assert.deepEqual(unload.removed_indexes, [-1]);
  const occupancy = previous.upstream.sections.find(row => row.id === burstLane).occupancy;
  assert.ok(previous.upstream.pending > 0, "rows are pending at the dropped section");
  assert.equal(unload.removed_agent_ids.length, occupancy + previous.upstream.pending);
  assert.ok(unload.removed_agent_ids.filter(id => id.startsWith("trip-burst-")).length > 50);
});

// C-154: a follow deferred because a seam is occupied holds the upstream meso → micro handoff until the shift, so the
// window entry's pending rows drain. Without it the 10 km run overruns at tick 4920 (four rows pending at the entry).
test("C-154 inlet hold: a deferred follow hands no trip from meso to micro until the shift", () => {
  assert.equal(follow.error, null);
  const { ticks } = follow;
  let deferredSince = null;
  let deferrals = 0;
  for (const { tick, events } of ticks) {
    if (events.some(event => event.type === "window_shift_deferred")) {
      deferredSince = tick;
      deferrals++;
    }
    if (events.some(event => event.type === "window_shift")) deferredSince = null;
    if (deferredSince !== null) assert.equal(events.some(inbound), false, `meso → micro handoff at tick ${tick} during a deferral`);
  }
  assert.ok(deferrals > 1);
  assert.equal(followInletHold({ deferralReason: "seam_occupied" }), true);
  assert.equal(followInletHold({ deferralReason: "would_strand_ego" }), false);
  assert.equal(followInletHold({ deferralReason: undefined }), false);
});

// Ruling P2-T5c: the C-154-off contrast. The ego option inletHold: false (default true) turns the hold off, for Task 8's contrast
// record only; without it the 10 km run overruns at tick 4920 and nothing is held.
test("C-154 off (inletHold: false): the 10 km run ends with EgoWindowOverrun at tick 4920 and holds nothing", () => {
  const world = new HybridCorridorWorld();
  world.reset(egoTrialForTest({ ...TEN_KM, inletHold: false }));
  let last = null, error = null;
  try {
    while (!world.done) last = world.step();
  } catch (thrown) {
    error = thrown;
  }
  assert.ok(error instanceof EgoWindowOverrun, error?.message);
  assert.equal(last.observation.tick, 4920);
  assert.match(error.message, /at tick 4920/);
  assert.deepEqual(last.observation.exploration.seam_hold, { count: 0, max_ticks: 0, total_ticks: 0 });
  assert.equal(followInletHold({ deferralReason: "seam_occupied", inletHold: false }), false);
  assert.throws(() => egoTrialForTest({ ...TEN_KM, inletHold: "no" }), /boolean ego inletHold/);
});

// Ruling P2-T5c: the held ticks are reported (Task 8 Step 4a stops on max held ticks > 300 as on max deferred ticks).
// On the 10 km run every deferral is seam_occupied, so each deferred shift is one held run of deferred_ticks ticks.
test("C-154 inlet hold: the held ticks are counted in the exploration output", () => {
  assert.equal(follow.error, null);
  const { ticks, reset } = follow;
  assert.deepEqual(reset.exploration.seam_hold, { count: 0, max_ticks: 0, total_ticks: 0 });
  const held = ticks.flatMap(row => row.events).filter(event => event.type === "window_shift" && event.deferred_ticks > 0)
    .map(event => event.deferred_ticks);
  const final = ticks.at(-1).state.seam_hold;
  assert.ok(final.count > 0 && final.max_ticks > 0 && final.total_ticks > 0);
  assert.deepEqual(final, { count: held.length, max_ticks: Math.max(...held), total_ticks: held.reduce((sum, value) => sum + value, 0) });
  // Monotone and consistent on every tick.
  let previous = reset.exploration.seam_hold;
  for (const { tick, state } of ticks) {
    const now = state.seam_hold;
    assert.ok(now.total_ticks >= previous.total_ticks && now.count >= previous.count && now.max_ticks >= previous.max_ticks, `tick ${tick}`);
    assert.ok(now.max_ticks <= now.total_ticks && now.count <= now.total_ticks);
    previous = now;
  }
});

// C-151 worst case: entry 1, before the first wave-0 request (tick 4 for seed 47), so all F10 traffic starts behind a free
// ego at 13 m/s, the tie case of R11. No seed scan.
test("C-151 worst case: an unobstructed ego at 13 m/s", t => {
  assert.equal(worst.error, null);
  const { trial, ticks } = worst;
  // Tie fallback (plan Task 5): needed only if a wave-0 trip is requested at the entry tick and admitted ahead of the ego.
  const firstRequest = Math.min(...createWaveDemand({ seed: 47, fromWave: 0, toWave: 1 }).map(trip => trip.request_tick));
  assert.ok(firstRequest > 1);
  t.diagnostic(`form: entryTick 1 without demandStartTick (first wave-0 request at tick ${firstRequest})`);
  // Route position along the main lanes: lane → chunk index, plus the prefix of the chunk lengths from the first index.
  const first = trial.chunks[0].index;
  const startOf = new Map();
  let at = 0;
  for (let index = first; index <= trial.egoRoute.goalIndex + 4; index++) {
    startOf.set(mainLane(index), at);
    at += generateCorridorChunk({ seed: 47, index }).main.length_m;
  }
  let nearest = Infinity;
  for (const { tick, agents, ego } of ticks) {
    if (!ego.spawned) continue;
    const row = agents.find(agent => agent.id === "ego");
    const front = startOf.get(row.lane_id) + row.s_m + row.length_m / 2;
    for (const other of agents) {
      if (other.id === "ego") continue;
      const rear = startOf.get(other.lane_id) + other.s_m - other.length_m / 2;
      if (rear > front - 1e-9) nearest = Math.min(nearest, rear - front);
      assert.ok(!(rear > front - 1e-9 && rear - front <= 100), `micro leader ${other.id} ${rear - front} m ahead at tick ${tick}`);
    }
  }
  const spawned = ticks.filter(row => row.ego.spawned);
  const meanSpeed = (spawned.at(-1).ego.route_s_m - spawned[0].ego.route_s_m) / ((spawned.at(-1).tick - spawned[0].tick) * 0.1);
  const final = ticks.at(-1);
  const share = final.unloaded / (final.requested - 1);
  t.diagnostic(`worst case 25 km (entry 1): mean ego speed ${meanSpeed.toFixed(4)} m/s, nearest leader ${nearest} m, ` +
    `unloaded ${final.unloaded} / ${final.requested - 1} F10 trips = ${share.toFixed(4)}`);
  assert.equal(final.ego.goal_reached, true);
  assert.ok(meanSpeed >= 12.9, `mean speed ${meanSpeed}`);
  // A high share is the documented R11 dependency, not a bug; Task 8 Step 4a is the gate.
  assert.ok(Number.isFinite(share));
});

test("loaded chunks stay bounded", () => {
  assert.equal(nominal.error, null);
  const { trial, ticks } = nominal;
  const { upstreamChunks, behindChunks, aheadChunks, mesoAheadChunks, extendBatch } = trial.ego;
  const bound = upstreamChunks + (behindChunks + 1 + aheadChunks) + mesoAheadChunks + extendBatch;
  const peak = Math.max(...ticks.map(row => row.loaded_chunks));
  assert.ok(peak <= bound, `peak ${peak} > ${bound}`);
  assert.equal(ticks.at(-1).ego.goal_reached, true);
});

// R12 (T5): completed and unloaded trips leave #byId, which then holds only the generated trips not yet requested and
// the requested F10 trips still in the model; the layout is trimmed with the loaded chunks.
test("R12: ego-mode state is trimmed on completion and unload", () => {
  assert.equal(nominal.error, null);
  const { ticks } = nominal;
  for (const { tick, sizes, requested, completed, unloaded, loaded_chunks } of ticks) {
    const inModel = requested - (requested > 0 && tick >= 800 ? 1 : 0) - completed - unloaded;
    assert.equal(sizes.by_id, sizes.pending_demand + inModel, `by_id at tick ${tick}`);
    assert.ok(sizes.pending_demand <= 24, "at most two waves are generated ahead");
    assert.deepEqual([sizes.chunks, sizes.sections, sizes.section_info, sizes.loaded_chunks], Array(4).fill(loaded_chunks));
  }
  assert.ok(ticks.at(-1).unloaded > 0 && ticks.at(-1).completed > 0);
  assert.throws(() => new HybridCorridorWorld().egoStateSizes(), /requires an ego trial/);
});

test("unload off stops cleanly at the loaded-chunk limit", () => {
  // R8: upstreamChunks + routeChunks + aheadChunks + mesoAheadChunks = 2 + 260 + 2 + 2 = 266 > 256.
  assert.equal(EXTENSION_CHUNK_LIMIT, 256);
  assert.throws(() => new HybridCorridorWorld().reset(egoTrialForTest({ entryTick: 800, routeChunks: 260, timeLimitTicks: 18_000, unload: false })),
    error => error instanceof InvalidExplorationAction && /EXTENSION_CHUNK_LIMIT/.test(error.message));
  assert.throws(() => egoTrialForTest({ entryTick: 800, routeChunks: 251, timeLimitTicks: 18_000, unload: false }), /EXTENSION_CHUNK_LIMIT 256/);
  // 2 + 250 + 2 + 2 = 256 is accepted; unloading on has no such limit.
  assert.doesNotThrow(() => new HybridCorridorWorld().reset(egoTrialForTest({ entryTick: 800, routeChunks: 250, timeLimitTicks: 18_000, unload: false })));
  assert.doesNotThrow(() => new HybridCorridorWorld().reset(egoTrialForTest({ entryTick: 800, routeChunks: 260, timeLimitTicks: 18_000 })));
});

test("two identical runs give identical traces", () => {
  assert.equal(follow.error, null);
  assert.equal(traceOf(egoTrialForTest(TEN_KM)), follow.traceSha256);
});

// Task 4 carry m2: R8 keeps mesoAheadChunks ahead, so a follow target that does not fit the loaded chunks is an error,
// not a silent skip. Injecting extendBatch 0 past resolveEgo stops extension, so the target window [2, 5] needs chunk 6.
test("a follow target beyond the loaded chunks is a named error (R8)", () => {
  const trial = egoTrialForTest(TEN_KM);
  const world = new HybridCorridorWorld();
  world.reset({ ...trial, ego: { ...trial.ego, extendBatch: 0 } });
  let last;
  let error;
  for (let step = 0; step < TEN_KM.timeLimitTicks && !error; step++) {
    try {
      last = world.step().observation;
    } catch (caught) {
      error = caught;
    }
  }
  assert.match(error?.message ?? "", /Follow target 2 is beyond the loaded chunks \(R8\)/);
  assert.equal(last.exploration.ego.chunk_index, 3);
  assert.equal(world.egoRow().route_s_m, last.exploration.ego.route_s_m, "thrown before the world changed");
  assert.throws(() => world.step(), /failed on an earlier step/);
});

test("the window reaches the goal chunk without a selectWindow error", () => {
  const trial = egoTrialForTest(SHORT);
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const shifts = [];
  let observation;
  while (!world.done) {
    let events;
    ({ observation, events } = world.step());
    shifts.push(...events.filter(event => event.type === "window_shift"));
  }
  assert.equal(observation.exploration.ego.goal_reached, true);
  assert.ok(shifts.length >= 1);
  assert.equal(shifts.at(-1).to_indexes[0], trial.egoRoute.goalIndex - 1);
  assert.equal(observation.exploration.window_indexes[0], trial.egoRoute.goalIndex - 1);
  // No deferral on this run, so C-154 never holds.
  assert.ok(shifts.every(shift => shift.deferred_ticks === 0));
  assert.deepEqual(observation.exploration.seam_hold, { count: 0, max_ticks: 0, total_ticks: 0 });
});

test("goal ends the run", () => {
  const ego = { entryTick: 800, routeChunks: 3, timeLimitTicks: 6000 };
  const trial = egoTrialForTest(ego);
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const length = routeLength(47, 0, 3);
  let spawned = false;
  let observation;
  let result;
  const arrivalIds = [];
  while (!world.done) {
    result = world.step();
    const { events } = result;
    ({ observation } = result);
    arrivalIds.push(...events.filter(event => event.type === "network_arrival").map(event => event.agent_id));
    const state = observation.exploration;
    assert.equal(state.requested, identity(state), `identity at tick ${observation.tick}`);
    assert.equal(events.some(egoEvent), false);
    const present = observation.agents.some(agent => agent.id === "ego");
    if (present) spawned = true;
    if (spawned) {
      assert.ok(present, `ego in observation.agents at tick ${observation.tick}`);
      const row = world.egoRow();
      assert.equal(row.agent_id, "ego");
      assert.equal(row.type, "car");
      assert.equal(row.cruise_speed_mps, 13);
      assert.equal(row.destination_lane_id, generateCorridorChunk({ seed: 47, index: 2 }).main.entry_lane_id);
      assert.equal(row.route_s_m, state.ego.route_s_m);
      assert.equal(row.remaining_route_m, state.ego.remaining_route_m);
      if (!state.ego.goal_reached) assert.equal(row.route_lane_ids[0], state.ego.lane_id);
      assert.ok(state.ego.rear_margin_m >= 0 && state.ego.front_margin_m >= 0);
      assert.equal(state.ego.observation_complete, Math.min(state.ego.rear_margin_m, state.ego.front_margin_m) >= 100);
    }
  }
  const { ego: final } = observation.exploration;
  assert.ok(observation.tick < 6000, "the goal, not the time limit, ends the run");
  assert.equal(final.goal_reached, true);
  assert.ok(final.route_s_m >= length);
  assert.equal(final.remaining_route_m, 0);
  assert.equal(result.done, true);
  assert.equal(result.end_reason, "goal_reached");
  // R11, R12: the lazily generated waves request exactly the F10 trips due by the final tick, in order (review I1).
  const due = createWaveDemand({ seed: 47, fromWave: 0, toWave: 20 }).filter(trip => trip.request_tick <= observation.tick);
  assert.deepEqual(arrivalIds, due.map(trip => trip.id));
  assert.ok(due.length > createExplorationTrial({ ego }).demand.length, "the run requests trips beyond the waves held at reset");
  assert.equal(observation.exploration.requested, arrivalIds.length + 1, "the wave trips plus the ego");
  assert.throws(() => world.step());
});

test("the time limit ends the run before the goal", () => {
  const world = new HybridCorridorWorld();
  world.reset(egoTrialForTest({ entryTick: 800, routeChunks: 3, timeLimitTicks: 900 }));
  let result;
  while (!world.done) result = world.step();
  assert.equal(result.observation.tick, 900);
  assert.equal(result.done, true);
  assert.equal(result.end_reason, "duration_reached");
  assert.equal(result.observation.exploration.ego.spawned, true);
  assert.equal(result.observation.exploration.ego.goal_reached, false);
  assert.throws(() => world.step());
});

// R4: seed 16 (found by a scan of seeds 1–40) has a car on the chunk 0/1 seam when the ego enters chunk 2, so the follow
// request is deferred under the existing window_shift rebuild rules and retried each tick.
test("a deferred follow reports window_shift_deferred once and the shift carries deferred_ticks", () => {
  const world = new HybridCorridorWorld();
  world.reset(egoTrialForTest(SHORT, { seed: 16 }));
  const events = [];
  let observation;
  while (!world.done) {
    let stepEvents;
    ({ observation, events: stepEvents } = world.step());
    events.push(...stepEvents.filter(followed));
    if (observation.exploration.ego.spawned) assert.ok(observation.exploration.window_indexes.includes(observation.exploration.ego.chunk_index));
  }
  assert.equal(observation.exploration.ego.goal_reached, true);
  const deferred = events.filter(event => event.type === "window_shift_deferred");
  const shifts = events.filter(event => event.type === "window_shift");
  assert.equal(deferred.length, 1);
  assert.equal(shifts.length, 1);
  assert.deepEqual(Object.keys(deferred[0]).sort(), ["decision_tick", "reason", "requested_index", "tick", "type"]);
  assert.equal(deferred[0].reason, "seam_occupied");
  assert.equal(deferred[0].requested_index, shifts[0].to_indexes[0]);
  // The request was deferred on every tick from its first deferral until the shift.
  assert.ok(shifts[0].deferred_ticks > 0);
  assert.equal(shifts[0].deferred_ticks, shifts[0].tick - deferred[0].tick);
  // C-154 held every deferred (seam_occupied) tick, and reset clears the counters (ruling P2-T5c).
  const { deferred_ticks: ticks } = shifts[0];
  assert.deepEqual(observation.exploration.seam_hold, { count: 1, max_ticks: ticks, total_ticks: ticks });
  assert.deepEqual(world.reset(egoTrialForTest(SHORT, { seed: 16 })).exploration.seam_hold, { count: 0, max_ticks: 0, total_ticks: 0 });
});

// R5 is defensive: the forward-only follow never strands the ego. The injected scheduled move stands in for a future
// window source (review I2): at tick 900 the ego is in chunk 0, so the window [1, 4] would strand it.
test("R5: a window that would strand the ego is deferred with would_strand_ego", () => {
  const trial = egoTrialForTest(SHORT);
  const world = new HybridCorridorWorld();
  world.reset({ ...trial, moves: [{ tick: 900, micro_from: 1 }] });
  const events = [];
  let observation;
  while (!world.done) {
    let stepEvents;
    ({ observation, events: stepEvents } = world.step());
    events.push(...stepEvents.filter(event => followed(event) || egoEvent(event)));
    const { ego, window_indexes } = observation.exploration;
    if (ego.spawned) assert.ok(window_indexes.includes(ego.chunk_index), `ego chunk in the window at tick ${observation.tick}`);
  }
  assert.equal(observation.exploration.ego.goal_reached, true);
  assert.equal(events.some(egoEvent), false, "no ego scale_transfer, network_exit or network_arrival");
  const deferred = events.filter(event => event.type === "window_shift_deferred");
  const shifts = events.filter(event => event.type === "window_shift");
  assert.equal(deferred.length, 1);
  assert.deepEqual({ tick: deferred[0].tick, requested_index: deferred[0].requested_index, reason: deferred[0].reason },
    { tick: 901, requested_index: 1, reason: "would_strand_ego" });
  assert.equal(shifts.length, 1);
  assert.deepEqual(shifts[0].to_indexes, [1, 2, 3, 4]);
  assert.equal(shifts[0].tick, 1136);
  assert.equal(shifts[0].deferred_ticks, 235);
  assert.equal(shifts[0].deferred_ticks, shifts[0].tick - deferred[0].tick);
  // C-154 does not hold on a would_strand_ego deferral: of the 235 deferred ticks only the last 2, once the ego is inside
  // the target window and the seam is occupied, are held (ruling P2-T5c counters).
  assert.deepEqual(observation.exploration.seam_hold, { count: 1, max_ticks: 2, total_ticks: 2 });
});

test("egoWindowCheck refuses a window without the ego lane", () => {
  const windowLaneIds = new Set(["lane-a", "lane-b", "lane-c"]);
  assert.deepEqual(egoWindowCheck({ windowLaneIds, egoLaneId: "lane-b", rearMarginM: 120, frontMarginM: 900 }), { ok: true, reason: null });
  assert.deepEqual(egoWindowCheck({ windowLaneIds, egoLaneId: "lane-b", rearMarginM: 0, frontMarginM: 0 }), { ok: true, reason: null });
  assert.deepEqual(egoWindowCheck({ windowLaneIds, egoLaneId: "lane-d", rearMarginM: 120, frontMarginM: 900 }),
    { ok: false, reason: "would_strand_ego" });
  assert.deepEqual(egoWindowCheck({ windowLaneIds, egoLaneId: "lane-a", rearMarginM: -1, frontMarginM: 900 }),
    { ok: false, reason: "would_strand_ego" });
  assert.deepEqual(egoWindowCheck({ windowLaneIds, egoLaneId: "lane-c", rearMarginM: 120, frontMarginM: -0.5 }),
    { ok: false, reason: "would_strand_ego" });
});

test("windowMargins and egoOverrunCheck measure from the ego centre and front (R6, R7)", () => {
  const trial = egoTrialForTest(TEN_KM);
  const lengths = [0, 1, 2, 3].map(index => trial.sectionInfo.get(generateCorridorChunk({ seed: 47, index }).main.entry_lane_id).length_m);
  const window = selectWindow(trial, 0);
  const egoLaneId = generateCorridorChunk({ seed: 47, index: 1 }).main.entry_lane_id;
  const margins = windowMargins({ trial, window, egoLaneId, egoS: 10, egoLengthM: 4 });
  const total = lengths.reduce((sum, length) => sum + length, 0);
  assert.ok(Math.abs(margins.rear_margin_m - (lengths[0] + 10)) < 1e-9);
  assert.ok(Math.abs(margins.front_margin_m - (total - lengths[0] - 10)) < 1e-9);
  assert.equal(margins.exit_margin_m, margins.front_margin_m - 2);
  // An ego behind the window has a negative rear margin.
  const ahead = windowMargins({ trial, window: selectWindow(trial, 1), egoLaneId: window.sections[0].id, egoS: 5, egoLengthM: 4 });
  assert.ok(Math.abs(ahead.rear_margin_m - (5 - lengths[0])) < 1e-9);
  // R6: throw when the front is closer to the exit than two ticks of travel at max(cruise, speed).
  assert.equal(egoOverrunCheck({ exitMarginM: 2.6, cruiseMps: 13, speedMps: 0, stepS: 0.1 }), false);
  assert.equal(egoOverrunCheck({ exitMarginM: 2.59, cruiseMps: 13, speedMps: 0, stepS: 0.1 }), true);
  assert.equal(egoOverrunCheck({ exitMarginM: 3.9, cruiseMps: 13, speedMps: 20, stepS: 0.1 }), true);
  assert.equal(egoOverrunCheck({ exitMarginM: 4, cruiseMps: 13, speedMps: 20, stepS: 0.1 }), false);
});

test("manual window_index and extend_chunks are rejected in ego mode", () => {
  const world = new HybridCorridorWorld();
  world.reset(egoTrialForTest(SHORT));
  assert.equal(world.step().observation.tick, 1);
  for (const actions of [{ window_index: 1 }, { window_index: 0 }, { extend_chunks: 2 }, { window_index: 1, extend_chunks: 2 }]) {
    assert.throws(() => world.step(actions), error => error instanceof InvalidExplorationAction && /ego mode/.test(error.message),
      JSON.stringify(actions));
  }
  // Action errors leave the tick unchanged and do not latch.
  assert.equal(world.step().observation.tick, 2);
});

test("C-152 overrun: a deferred follow ends with EgoWindowOverrun before the exit, tick unchanged", () => {
  assert.equal(overrun.error, null);
  const { ticks, overrun: error, overrunCalls, stepsWithCalls, egoRow, next } = overrun;
  assert.ok(error instanceof EgoWindowOverrun, `${error?.name}: ${error?.message}`);
  const last = ticks.at(-1);
  assert.equal(error.tick, last.tick, "the world's tick is the last observed tick");
  assert.equal(error.front_margin_m, last.ego.front_margin_m);
  assert.equal(egoRow.route_s_m, last.ego.route_s_m, "the ego did not move");
  // The check runs before any meso or micro call (brief Step 3, review I1); the wrappers see both on every earlier step.
  assert.deepEqual(overrunCalls, []);
  assert.equal(stepsWithCalls, ticks.length);
  // Thrown before the exit: the ego's front (centre + 4.63 / 2 m) is still inside the window, within two ticks of travel
  // at max(cruise, speed), and on the first tick it could fire: one tick earlier the margin was at least the threshold
  // (review m3).
  const exit = error.front_margin_m - 4.63 / 2;
  const threshold = 2 * Math.max(13, last.speed) * 0.1;
  assert.ok(exit >= 0 && exit < threshold, `exit margin ${exit}, threshold ${threshold}`);
  assert.ok(exit >= threshold - last.speed * 0.1 - 1e-9, `exit margin ${exit} fired late`);
  const previous = ticks.at(-2);
  assert.ok(previous.ego.front_margin_m - 4.63 / 2 >= 2 * Math.max(13, previous.speed) * 0.1);
  assert.match(error.message, /spec §7\.1/);
  assert.equal(ticks.some(row => row.egoTransfer), false, "no ego scale_transfer");
  assert.match(next?.message ?? "", /failed on an earlier step/);
});

test("observation_complete turns false before overrun", () => {
  assert.equal(overrun.error, null);
  const { ticks } = overrun;
  assert.ok(overrun.overrun instanceof EgoWindowOverrun, "the run ends in the overrun");
  const spawned = ticks.filter(row => row.ego.spawned);
  assert.ok(spawned.some(row => row.ego.observation_complete === true));
  // Every recorded tick is observed before the overrun step (which throws with the tick unchanged), so any false row is
  // strictly before it; the first one comes after a complete tick, as the front margin falls below radius_m.
  const firstFalse = spawned.findIndex((row, at) => at > 0 && row.ego.observation_complete === false &&
    spawned[at - 1].ego.observation_complete === true);
  assert.ok(firstFalse > 0, "some tick before the overrun is incomplete");
  assert.ok(spawned[firstFalse].ego.front_margin_m < 100);
  assert.equal(ticks.at(-1).ego.observation_complete, false);
});

test("reset rejects radius_m beyond the window", () => {
  assert.throws(() => new HybridCorridorWorld().reset(egoTrialForTest({ ...SHORT, radiusM: 401, behindChunks: 1 })),
    error => error instanceof InvalidExplorationAction && /spec §7\.1/.test(error.message));
  // min(behindChunks, aheadChunks) × the 400 m chunk span is the limit, inclusive.
  assert.doesNotThrow(() => new HybridCorridorWorld().reset(egoTrialForTest({ ...SHORT, radiusM: 400, behindChunks: 1 })));
  assert.doesNotThrow(() => new HybridCorridorWorld().reset(egoTrialForTest({ ...SHORT, radiusM: 401, behindChunks: 2 })));
  assert.throws(() => egoTrialForTest({ ...SHORT, radiusM: 401, behindChunks: 2, aheadChunks: 1 }), /spec §7\.1/);
});

// Task 3 re-review n2: the lazy-demand guard, reached by injecting a trip that is due before the first tick.
test("the lazy-demand guard refuses a trip due before the tick", () => {
  const trial = egoTrialForTest(SHORT);
  const late = { ...trial, demand: [{ id: "trip-late", type: "car", request_tick: 0, desired_mps: 12 }, ...trial.demand] };
  const world = new HybridCorridorWorld();
  world.reset(late);
  assert.throws(() => world.step(), /Lazy demand fell behind at tick 1: trip-late was due earlier/);
});

// Task 3 re-review n1: a failed step latches until reset, and reset clears the latch.
test("reset clears the failure latch", () => {
  const trial = egoTrialForTest(SHORT);
  const world = new HybridCorridorWorld();
  world.reset({ ...trial, demand: [{ id: "trip-late", type: "car", request_tick: 0, desired_mps: 12 }, ...trial.demand] });
  assert.throws(() => world.step(), /Lazy demand fell behind/);
  assert.throws(() => world.step(), /failed on an earlier step \(Lazy demand fell behind/);
  world.reset(trial);
  assert.equal(world.step().observation.tick, 1);
  assert.equal(world.step().observation.tick, 2);
});

test("ego: null is ignored, as before ego mode", () => {
  assert.deepEqual(createExplorationTrial({ ego: null }), createExplorationTrial());
});

test("checkpoint is rejected in ego mode", () => {
  const world = new HybridCorridorWorld();
  world.reset(egoTrialForTest({ entryTick: 800, routeChunks: 3, timeLimitTicks: 6000 }));
  world.step();
  assert.throws(() => world.checkpoint(), error => error instanceof InvalidExplorationAction &&
    error.message === "Checkpoints are not supported in ego mode (AV port P2)");
  const plain = new HybridCorridorWorld();
  plain.reset(createExplorationTrial());
  const saved = plain.checkpoint();
  assert.throws(() => world.restore(saved), error => error instanceof InvalidExplorationAction &&
    error.message === "Checkpoints are not supported in ego mode (AV port P2)");
});

test("C-151 demand source: fixed with unload off, next to the window with unload on", () => {
  for (const unload of [false, true]) {
    const trial = egoTrialForTest({ entryTick: 800, routeChunks: 25, timeLimitTicks: 18_000, unload });
    const window = selectWindow(trial, trial.manifest.generation.micro_indexes[0]);
    const source = demandSourceSection({ window, trial, unload });
    assert.equal(source, unload ? window.upstream.at(-1).id : trial.sections[0].id);
  }
  // A moved window moves the unload-on source with it; the unload-off source stays fixed.
  const trial = egoTrialForTest({ entryTick: 800, routeChunks: 25, timeLimitTicks: 18_000 });
  const moved = selectWindow(trial, 1);
  assert.equal(demandSourceSection({ window: moved, trial, unload: true }), generateCorridorChunk({ seed: 47, index: 0 }).main.entry_lane_id);
  assert.equal(demandSourceSection({ window: moved, trial, unload: false }), trial.sections[0].id);
  // The world routes wave trips through the helper (review I2). Wave 0 is requested by tick 300 and its travel time in
  // one upstream section is 308 ticks, so all 12 trips still sit in the section they entered.
  for (const unload of [false, true]) {
    const egoTrial = egoTrialForTest({ entryTick: 800, routeChunks: 3, timeLimitTicks: 6000, unload });
    const window = selectWindow(egoTrial, egoTrial.manifest.generation.micro_indexes[0]);
    const world = new HybridCorridorWorld();
    world.reset(egoTrial);
    let observation;
    for (let step = 0; step < 300; step++) ({ observation } = world.step());
    const occupancy = Object.fromEntries(observation.exploration.upstream.sections.map(row => [row.id, row.occupancy]));
    const [far, near] = [egoTrial.sections[0].id, window.upstream.at(-1).id];
    assert.notEqual(far, near);
    assert.deepEqual([occupancy[far], occupancy[near]], unload ? [0, 12] : [12, 0], `unload ${unload}`);
  }
});

// ---- AV P2 Task 9: ego pass-through (speed_caps, lane_change_requests, physics; R19, D1a/D1b) -------------------------

// Two identical worlds stepped together until `until(frame)` holds (or the run ends); returns the last frame of each.
function twinWorlds(trial, until) {
  const world = new HybridCorridorWorld();
  const twin = new HybridCorridorWorld();
  world.reset(trial);
  twin.reset(trial);
  let frame;
  let twinFrame;
  do {
    frame = world.step();
    twinFrame = twin.step();
  } while (!until(frame) && !world.done);
  assert.deepEqual(frame, twinFrame);
  return { world, twin, frame };
}

const egoAgent = frame => frame.observation.agents.find(agent => agent.id === "ego");

test("a cap naming a meso trip is rejected with the tick unchanged", () => {
  // Upstream meso trips: requested (network_arrival) and not yet handed to micro (meso_to_micro scale_transfer).
  const waiting = new Set();
  const { world, twin, frame } = twinWorlds(egoTrialForTest(SHORT), step => {
    for (const event of step.events) {
      if (event.type === "network_arrival") waiting.add(event.agent_id);
      if (inbound(event)) waiting.delete(event.agent_id);
    }
    return step.observation.exploration.ego.spawned && waiting.size > 0;
  });
  assert.ok(egoAgent(frame), "the ego is in micro");
  const micro = new Set(frame.observation.agents.map(agent => agent.id));
  const [meso] = waiting;
  assert.equal(micro.has(meso), false, `${meso} is not in micro`);
  const tick = frame.observation.tick;
  const pose = egoAgent(frame);
  const moving = id => ({ agent_id: id, position_m: pose.position_m, yaw_rad: pose.yaw_rad, velocity_mps: pose.velocity_mps });
  const notInMicro = /is not a vehicle in the microscopic window/;
  const objectRow = id => ({ id, kind: "debris", physics_state: "settled", position_m: pose.position_m, yaw_rad: 0, length_m: 1,
    width_m: 1, height_m: 0.5 });
  const invalid = [
    [{ speed_caps: [{ agent_id: meso, max_speed_mps: 3 }] }, notInMicro],
    [{ speed_caps: [{ agent_id: "ego", max_speed_mps: 3 }, { agent_id: meso, max_speed_mps: 3 }] }, notInMicro],
    [{ speed_caps: [{ agent_id: "ghost", max_speed_mps: 3 }] }, notInMicro],
    [{ speed_caps: [{ agent_id: "ego", max_speed_mps: -1 }] }, /^Invalid or duplicate speed cap$/],
    [{ speed_caps: [{ agent_id: "ego", max_speed_mps: 3 }, { agent_id: "ego", max_speed_mps: 4 }] }, /^Invalid or duplicate speed cap$/],
    [{ lane_change_requests: [{ agent_id: meso, zone_id: "zone" }] }, notInMicro],
    [{ physics: { moving: [moving(meso)] } }, notInMicro],
    [{ physics: { disabled: [{ agent_id: meso, position_m: pose.position_m, yaw_rad: pose.yaw_rad }] } }, notInMicro],
    [{ physics: { cleared: [meso] } }, notInMicro],
    // An injected object may not take a trip ID: the trip would collide with it when it reaches micro.
    [{ physics: { objects: [objectRow(meso)] } }, /takes a trip ID/],
    [{ physics: { objects: [objectRow("trip-999-0")] } }, /takes a trip ID/],
    [{ physics: { objects: [objectRow("ego")] } }, /takes a trip ID/],
  ];
  for (const [actions, message] of invalid) {
    assert.throws(() => world.step(actions), error => error instanceof InvalidExplorationAction && message.test(error.message),
      JSON.stringify(actions));
  }
  // The rejections changed nothing: the next plain step equals the twin's, at the next tick (and no failure latch).
  const next = world.step();
  assert.equal(next.observation.tick, tick + 1);
  assert.deepEqual(next, twin.step());
  // Pass-through keys stay ego-mode only.
  const plain = new HybridCorridorWorld();
  plain.reset(createExplorationTrial());
  for (const key of ["speed_caps", "lane_change_requests"]) {
    assert.throws(() => plain.step({ [key]: [] }), error => error instanceof InvalidExplorationAction, key);
  }
  assert.throws(() => plain.step({ physics: {} }), error => error instanceof InvalidExplorationAction);
});

test("empty pass-through keys leave the ego-mode frames unchanged", () => {
  const plain = new HybridCorridorWorld();
  const empty = new HybridCorridorWorld();
  const trial = egoTrialForTest(SHORT);
  plain.reset(trial);
  empty.reset(trial);
  let spawned = 0;
  while (!plain.done && spawned < 200) {
    const expected = plain.step();
    assert.deepEqual(empty.step({ speed_caps: [], lane_change_requests: [], physics: {} }), expected, `tick ${expected.observation.tick}`);
    if (expected.observation.exploration.ego.spawned) spawned++;
  }
  assert.equal(spawned, 200);
});

test("a forwarded lane_change_request is reported deferred unavailable_zone", () => {
  // Structural (R19, D1a note): migrating worlds have no lane-change zones, so this checks only that the request reaches
  // the inner world and the core's report comes back in applied_actions.
  const { world } = twinWorlds(egoTrialForTest(SHORT), frame => frame.observation.exploration.ego.spawned);
  const frame = world.step({ lane_change_requests: [{ agent_id: "ego", zone_id: "zone" }] });
  assert.deepEqual(frame.applied_actions.ego.lane_change_request, { zone_id: "zone", status: "deferred", reason: "unavailable_zone" });
  assert.equal(world.step().applied_actions.ego.lane_change_request, undefined);
});

test("a physics row defers the window with reason physical_actor", () => {
  // The physics side is a stand-in that replays the core's own trajectory one tick late: each moving row is the pose the
  // core reported for the ego on the previous tick (in the twin, which keeps the core in control).
  const trial = egoTrialForTest(TEN_KM);
  const chunkOneLength = generateCorridorChunk({ seed: 47, index: 1 }).main.length_m;
  const { world, twin, frame: start } = twinWorlds(trial, frame => {
    const ego = frame.observation.exploration.ego;
    return ego.spawned && ego.chunk_index === 1 && egoAgent(frame).s_m > chunkOneLength - 30;
  });
  assert.equal(start.observation.exploration.window_indexes[0], 0);
  const holdBefore = start.observation.exploration.seam_hold;
  let previous = start;
  const events = [];
  let twinShift = null;
  let afterDeferral = 0;
  for (let step = 0; step < 200 && afterDeferral < 20; step++) {
    const pose = egoAgent(previous);
    const frame = world.step({ physics: { moving: [{ agent_id: "ego", position_m: pose.position_m, yaw_rad: pose.yaw_rad,
      velocity_mps: pose.velocity_mps }] } });
    const twinFrame = twin.step();
    const ego = frame.observation.exploration.ego;
    assert.equal(egoAgent(frame).physics_state, "moving");
    // The physics ego is placed on the route from its pose: the twin's route progress one tick earlier.
    assert.ok(Math.abs(ego.route_s_m - previous.observation.exploration.ego.route_s_m) < 1e-6,
      `route_s_m ${ego.route_s_m} vs ${previous.observation.exploration.ego.route_s_m} at tick ${frame.observation.tick}`);
    assert.equal(ego.chunk_index, previous.observation.exploration.ego.chunk_index);
    assert.equal(frame.applied_actions.ego, undefined, "the core no longer drives the ego");
    events.push(...frame.events.filter(event => followed(event) || egoEvent(event)));
    twinShift ??= twinFrame.events.find(event => event.type === "window_shift") ?? null;
    if (events.some(event => event.type === "window_shift_deferred")) afterDeferral++;
    previous = twinFrame;
  }
  assert.ok(twinShift, "the core-driven twin moved its window");
  const deferred = events.filter(event => event.type === "window_shift_deferred");
  assert.equal(deferred.length, 1, "one deferral event for the request");
  assert.deepEqual({ requested_index: deferred[0].requested_index, reason: deferred[0].reason },
    { requested_index: twinShift.to_indexes[0], reason: "physical_actor" });
  assert.equal(events.some(event => event.type === "window_shift"), false, "the window never moves with a physical actor");
  assert.equal(events.some(egoEvent), false, "no ego scale_transfer, network_exit or network_arrival");
  // C-154 holds the inlet only for seam_occupied: a physical_actor deferral holds nothing.
  // Settling the ego (a disabled row) keeps it a physical actor: the window still holds.
  const pose = egoAgent(previous);
  const state = world.step({ physics: { disabled: [{ agent_id: "ego", position_m: pose.position_m, yaw_rad: pose.yaw_rad }] } })
    .observation.exploration;
  assert.deepEqual(state.seam_hold, holdBefore);
  assert.deepEqual(state.window_indexes, start.observation.exploration.window_indexes);
  assert.equal(identity(state), state.requested);
});
