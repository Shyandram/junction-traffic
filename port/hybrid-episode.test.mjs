import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createInterface } from "node:readline";
import test from "node:test";
import { fileURLToPath } from "node:url";

import { corridorVehicleBraking } from "../research/corridor-world.mjs";
import { createExplorationTrial, HybridCorridorWorld } from "../research/exploration-corridor.mjs";
import { HybridEpisode } from "./hybrid-episode.mjs";
import { buildMap } from "./observation.mjs";
import { CAP_FRACTION, createPlanner as createCapPlanner } from "./planners/cap.mjs";
import { listScenarios, SUITE_VERSION } from "./suite/index.mjs";
import { buildLongScenario, isLongScenario, LONG_TEMPLATES } from "./suite/long-corridor.mjs";

const ID = "long-corridor/10km";
const SEED = 1;

test("long-corridor ids are not in listScenarios and SUITE_VERSION stays 0.1.0", () => {
  assert.deepEqual([...LONG_TEMPLATES.keys()], [ID, "long-corridor/100km"]);
  assert.equal(isLongScenario(ID), true);
  assert.equal(isLongScenario("long-corridor/200km"), false);
  assert.equal(SUITE_VERSION, "0.1.0");
  assert.deepEqual(listScenarios().filter(row => isLongScenario(row.id)), []);
  assert.deepEqual(buildLongScenario(ID, SEED), buildLongScenario(ID, SEED));
  assert.equal(buildLongScenario("long-corridor/100km", SEED).trialOptions.ego.routeChunks, 250);
});

test("reset waits for the rear margin; a lane-change zone and an invalid cap are invalid_action", () => {
  const episode = new HybridEpisode({ scenarioId: ID, seed: SEED, radiusM: 120 });
  const reset = episode.reset();
  assert.equal(reset.tick, 0);
  assert.ok(reset.obs.ego.route_s_m >= 120);
  assert.equal(reset.obs.ego.observation_complete, true);
  const before = episode.worldTick;
  // P1's lane_change_options check stays (Task 7): the single-lane corridor offers no options.
  assert.deepEqual(reset.obs.route.lane_change_options, []);
  assert.throws(() => episode.step({ lane_change_zone_id: "missing" }), error => error.code === "invalid_action" &&
    /lane_change_options/.test(error.message));
  assert.throws(() => episode.step({ max_speed_mps: 8, lane_change_zone_id: "missing" }), { code: "invalid_action" });
  for (const cap of [-1, Number.NaN, Infinity, "8", null]) {
    assert.throws(() => episode.step({ max_speed_mps: cap }), error => error.code === "invalid_action" &&
      /max_speed_mps must be a finite number >= 0/.test(error.message), String(cap));
  }
  assert.equal(episode.worldTick, before);
  assert.equal(episode.tick, 0);
  assert.equal(episode.step({}).tick, 1);
  const record = episode.record();
  assert.equal(HybridEpisode.replay(ID, SEED, record.actions, { scenarioSha256: record.scenario_sha256 }), record.frames_sha256);
  assert.throws(() => episode.frames(), { code: "unsupported" });
  const noRecord = new HybridEpisode({ scenarioId: ID, seed: SEED, retainActions: false });
  noRecord.reset();
  assert.throws(() => noRecord.record(), { code: "unsupported" });
});

test("10 km B-RULE reproduces and replay matches", () => {
  const run = () => {
    const episode = new HybridEpisode({ scenarioId: ID, seed: SEED });
    episode.reset();
    while (!episode.ended) episode.step(null);
    assert.equal(episode.endReason, "goal_reached");
    return episode.record();
  };
  const left = run();
  const right = run();
  assert.equal(left.frames_sha256, right.frames_sha256);
  assert.equal(left.actions_sha256, right.actions_sha256);
  assert.equal(HybridEpisode.replay(ID, SEED, left.actions, { scenarioSha256: left.scenario_sha256 }), left.frames_sha256);
});

test("a 3 m/s cap is applied braking-limited for 50 ticks", () => {
  // The same form as the Task 0 pass-through test, through the port: L0 max_speed_mps -> speed_caps for the ego.
  const braking = corridorVehicleBraking("car");
  const dt = 0.1;
  const episode = new HybridEpisode({ scenarioId: ID, seed: SEED });
  let previous = episode.reset().obs.ego.speed_mps;
  assert.ok(previous > 3 + 1, `the ego is above the cap before it applies (${previous})`);
  let reached = false;
  for (let tick = 1; tick <= 50; tick++) {
    const result = episode.step({ max_speed_mps: 3 });
    assert.equal(result.applied.requested_speed_cap_mps, 3, `applied cap at tick ${tick}`);
    assert.equal(result.applied.lane_change_request, null);
    const speed = result.obs.ego.speed_mps;
    assert.ok(speed <= previous, `speed is non-increasing at tick ${tick}: ${previous} -> ${speed}`);
    assert.ok(previous - speed <= braking * dt + 1e-9, `drop is braking-limited at tick ${tick}: ${previous - speed}`);
    if (reached) assert.ok(speed <= 3 + 1e-9, `speed stays at or below the cap at tick ${tick}: ${speed}`);
    if (speed <= 3 + 1e-9) reached = true;
    previous = speed;
  }
  assert.ok(reached, "the ego reaches the cap");
  // An empty action hands the ego back to the rule layer: no cap is reported.
  assert.equal(episode.step(null).applied.requested_speed_cap_mps, null);
  assert.equal(episode.step({}).applied.requested_speed_cap_mps, null);
  // The cap rows are recorded and replayed.
  const record = episode.record();
  assert.deepEqual(record.actions.at(-3).proposals, [{ agent_id: "ego", max_speed_mps: 3 }]);
  assert.deepEqual(record.actions.at(-1).proposals, []);
  assert.equal(HybridEpisode.replay(ID, SEED, record.actions, { scenarioSha256: record.scenario_sha256 }), record.frames_sha256);
});

test("B-CAP 10 km reproduces and replays", () => {
  const run = () => {
    const planner = createCapPlanner();
    const episode = new HybridEpisode({ scenarioId: ID, seed: SEED });
    let result = episode.reset();
    let capped = 0;
    while (!episode.ended) {
      result = episode.step(planner.act(result.obs));
      if (result.applied.requested_speed_cap_mps === CAP_FRACTION * 13) capped++;
    }
    assert.equal(episode.endReason, "goal_reached");
    assert.equal(capped, episode.tick, "every step carries the B-CAP cap");
    return episode.record();
  };
  const left = run();
  const right = run();
  assert.equal(left.frames_sha256, right.frames_sha256);
  assert.equal(left.actions_sha256, right.actions_sha256);
  assert.equal(HybridEpisode.replay(ID, SEED, left.actions, { scenarioSha256: left.scenario_sha256 }), left.frames_sha256);
  // A tampered cap replays to other frames.
  const tampered = structuredClone(left.actions);
  const row = tampered.findLast(line => line.proposals.length);
  row.proposals[0].max_speed_mps = 2;
  assert.notEqual(HybridEpisode.replay(ID, SEED, tampered, { scenarioSha256: left.scenario_sha256 }), left.frames_sha256);
  // B-CAP is slower than B-RULE, so its frames differ from the B-RULE run.
  const rule = new HybridEpisode({ scenarioId: ID, seed: SEED });
  rule.reset();
  while (!rule.ended) rule.step(null);
  assert.notEqual(rule.record().frames_sha256, left.frames_sha256);
});

test("map_update appears exactly on extension and unload ticks and is an exact lane delta", () => {
  const build = buildLongScenario(ID, SEED);
  const trial = createExplorationTrial(build.trialOptions);
  const world = new HybridCorridorWorld();
  world.reset(trial);
  const episode = new HybridEpisode({ scenarioId: ID, seed: SEED, build });
  const reset = episode.reset();
  const lanes = new Map(reset.map.lanes.map(lane => [lane.id, lane]));
  for (let tick = 0; tick < reset.world_tick; tick++) world.step();
  let extended = 0, unloaded = 0, updates = 0, smaller = 0;
  while (!episode.ended) {
    const expected = world.step();
    const result = episode.step(null);
    assert.equal(Boolean(result.map_update), Boolean(expected.scene_update));
    if (!expected.scene_update) continue;
    updates++;
    const { map_update: delta } = result;
    assert.equal(delta.scene_revision, expected.scene_update.scene_revision);
    const next = new Map(buildMap(expected.scene_update.map).lanes.map(lane => [lane.id, lane]));
    // The delta is exactly the lanes that are new or whose successors changed, and exactly the lanes that went away.
    const sameSuccessors = (left, right) => left.successors.length === right.successors.length &&
      left.successors.every((id, index) => id === right.successors[index]);
    const addedIds = [...next.keys()].filter(id => !lanes.has(id) || !sameSuccessors(lanes.get(id), next.get(id)));
    const removedIds = [...lanes.keys()].filter(id => !next.has(id));
    assert.deepEqual(delta.added.lanes.map(lane => lane.id).sort(), addedIds.sort(), `added lanes at world tick ${episode.worldTick}`);
    assert.deepEqual([...delta.removed_lane_ids].sort(), removedIds.sort(), `removed lane ids at world tick ${episode.worldTick}`);
    for (const lane of delta.added.lanes) assert.deepEqual(lane, next.get(lane.id));
    if (delta.added.lanes.length < next.size) smaller++;
    for (const id of delta.removed_lane_ids) lanes.delete(id);
    for (const lane of delta.added.lanes) lanes.set(lane.id, lane);
    assert.deepEqual(lanes, next);
    if (expected.events.some(event => event.type === "network_extend")) {
      assert.ok(delta.added.lanes.length > 0);
      extended++;
    }
    if (expected.events.some(event => event.type === "network_unload")) {
      assert.ok(delta.removed_lane_ids.length > 0);
      unloaded++;
    }
  }
  // Several updates of each kind, so a cumulative removal list or a full-map update cannot pass.
  assert.ok(extended >= 3 && unloaded >= 3, `${extended} extensions, ${unloaded} unloads`);
  assert.equal(smaller, updates, "every update is smaller than the whole map");
});

test("step_result bytes do not grow with distance over stdio", async () => {
  const child = spawn(process.execPath, [fileURLToPath(new URL("./server.mjs", import.meta.url))], { stdio: ["pipe", "pipe", "inherit"] });
  const stream = createInterface({ input: child.stdout });
  const lines = stream[Symbol.asyncIterator]();
  const request = async message => {
    child.stdin.write(`${JSON.stringify(message)}\n`);
    const { value } = await lines.next();
    assert.ok(value, "the stdio server closed before replying");
    const reply = JSON.parse(value);
    assert.notEqual(reply.type, "error", reply.message);
    return { reply, bytes: Buffer.byteLength(value) };
  };
  try {
    const { reply: greeting } = await request({ type: "hello", protocol_version: "1.0" });
    assert.deepEqual(greeting.capabilities.backends, ["corridor", "hybrid"]);
    const { reply: reset } = await request({ type: "reset", scenario_id: ID, seed: SEED });
    assert.equal(reset.type, "observation");
    const early = [], late = [];
    // The same episode in process: the stdio map_update must be the in-process one, tick for tick.
    const local = new HybridEpisode({ scenarioId: ID, seed: SEED });
    local.reset();
    let updates = 0;
    for (let tick = 1; ; tick++) {
      const expected = local.step(null);
      const { reply, bytes } = await request({ type: "step", tick, action: null });
      assert.deepEqual(reply.map_update, JSON.parse(JSON.stringify(expected.map_update)), `map_update at tick ${tick}`);
      if (reply.map_update) updates++;
      const progress = reply.obs.ego.route_s_m;
      if (progress >= 1_000 && progress < 2_000) early.push(bytes);
      if (progress >= 8_000 && progress < 9_000) late.push(bytes);
      if (progress >= 9_000 || reply.terminated || reply.truncated) break;
    }
    assert.ok(early.length > 0 && late.length > 0);
    assert.ok(updates >= 3, `${updates} map_update messages over stdio`);
    const mean = rows => rows.reduce((sum, bytes) => sum + bytes, 0) / rows.length;
    assert.ok(mean(late) <= 1.5 * mean(early), `${mean(late)} vs ${mean(early)} bytes`);
    await request({ type: "close" });
  } finally {
    stream.close();
    child.stdin.end();
    child.kill();
  }
});

// Synthetic builds (ruling P3, as in the P1 tests): the template with ego or limit overrides. A small radius keeps reset short.
function synthetic({ ego = {}, limits = {} } = {}) {
  const base = buildLongScenario(ID, SEED);
  return { ...base, trialOptions: { ...base.trialOptions, ego: { ...base.trialOptions.ego, ...ego } },
    ego: { ...base.ego, ...ego }, limits: { ...base.limits, ...limits } };
}
const syntheticEpisode = build => new HybridEpisode({ scenarioId: ID, seed: SEED, build, radiusM: 1 });

test("ego_blocked: under 1 m of progress over egoBlockedS ends the episode at the earliest allowed tick", () => {
  // An ego that creeps at 0.1 m/s makes under 1 m in 5 s (50 ticks) once it has spawned at world tick 50.
  const episode = syntheticEpisode(synthetic({ ego: { entryTick: 50, desiredMps: 0.1 }, limits: { egoBlockedS: 5 } }));
  const reset = episode.reset();
  assert.equal(reset.world_tick, 50);
  assert.equal(episode.ended, false);
  let result;
  while (!episode.ended) result = episode.step(null);
  assert.equal(result.end_reason, "ego_blocked");
  assert.equal(episode.endReason, "ego_blocked");
  assert.equal(result.truncated, true);
  assert.equal(result.terminated, false);
  assert.match(result.end_detail, /^ego_blocked: under 1 m of route progress over the last 5 s$/);
  // Spawn tick 50 plus the 50-tick window, and not one tick earlier.
  assert.equal(episode.worldTick, 100);
  assert.equal(result.tick, 50);
  assert.throws(() => episode.step(null), { code: "episode_ended" });
});

test("time_limit: the run ends truncated at the time limit", () => {
  const first = syntheticEpisode(synthetic({ ego: { entryTick: 50 } })).reset().world_tick;
  const limit = first + 5;
  const episode = syntheticEpisode(synthetic({ ego: { entryTick: 50, timeLimitTicks: limit }, limits: { durationTicks: limit } }));
  assert.equal(episode.reset().world_tick, first);
  let result;
  while (!episode.ended) result = episode.step(null);
  assert.equal(result.end_reason, "time_limit");
  assert.equal(result.truncated, true);
  assert.equal(result.terminated, false);
  assert.equal(result.end_detail, null);
  assert.equal(episode.worldTick, limit);
  assert.equal(result.tick, 5);
});

test("engine_error: a window overrun throws engine_error and ends the episode", () => {
  // The window stays at reset, so the ego reaches its exit and the step-start check refuses the next step.
  const episode = syntheticEpisode(synthetic({ ego: { entryTick: 50, followWindow: false } }));
  episode.reset();
  let error = null;
  for (let step = 0; step < 5_000 && !error; step++) {
    try {
      episode.step(null);
    } catch (thrown) {
      error = thrown;
    }
  }
  assert.ok(error, "the ego never overran the window");
  assert.equal(error.code, "engine_error");
  assert.match(error.message, /microscopic window exit/);
  assert.equal(episode.ended, true);
  assert.equal(episode.endReason, "engine_error");
  assert.throws(() => episode.step(null), { code: "episode_ended" });
});

// AV P2 Task 8 (M4): the measurement hooks. Timing runs switch the hashes off; hash and rss runs read the raw frames, the
// last exploration observation and the ego-mode state sizes (plan Task 8 interface, R12).
test("M4 hooks: hashFrames off, onFrame sees every raw frame, exploration and egoStateSizes read the live world", () => {
  const frames = [];
  const hooked = new HybridEpisode({ scenarioId: ID, seed: SEED, onFrame: frame => frames.push(frame.observation.tick) });
  const plain = new HybridEpisode({ scenarioId: ID, seed: SEED, hashFrames: false, retainActions: false });
  assert.throws(() => plain.egoStateSizes(), { code: "protocol" });
  hooked.reset();
  plain.reset();
  assert.deepEqual(frames, Array.from({ length: hooked.worldTick }, (_, at) => at + 1));
  for (let step = 0; step < 50; step++) {
    hooked.step(null);
    plain.step(null);
  }
  assert.equal(frames.length, hooked.worldTick);
  assert.equal(frames.at(-1), hooked.worldTick);
  const exploration = hooked.exploration;
  assert.equal(exploration.ego.spawned, true);
  assert.ok(Number.isSafeInteger(exploration.unloaded));
  assert.deepEqual(Object.keys(hooked.egoStateSizes()).sort(), ["by_id", "chunks", "loaded_chunks", "pending_demand", "section_info",
    "sections"]);
  assert.deepEqual(plain.egoStateSizes(), hooked.egoStateSizes());
  assert.deepEqual(plain.exploration, exploration);
  // Hashing off: no record, and the hashing does not change the world.
  assert.throws(() => plain.record(), { code: "unsupported" });
  assert.match(hooked.record().frames_sha256, /^[0-9a-f]{64}$/);
});
