import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { corridorVehicleProfile } from "../research/corridor-world.mjs";
import { canonicalJson } from "../studio/lab/provenance.mjs";
import { Episode, EpisodeError } from "./episode.mjs";
import { buildObservation } from "./observation.mjs";
import { buildScenario, listScenarios } from "./suite/index.mjs";
import { runBuild } from "./suite/run.mjs";

const IDS = listScenarios().map(row => row.id);
const FIRST = IDS[0];
const speedOf = obs => Math.hypot(...obs.ego.velocity_mps);
const sha256Lines = rows => {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(`${canonicalJson(row)}\n`);
  return hash.digest("hex");
};

// Runs an episode to its end, choosing each action from the latest observation.
function runEpisode(episode, choose = () => null) {
  let result = episode.reset();
  const steps = [];
  while (!episode.ended) {
    result = episode.step(choose(result.obs, result.tick));
    steps.push(result);
  }
  return steps;
}

const expectEpisodeError = (code, fn) => assert.throws(fn, error => {
  assert.ok(error instanceof EpisodeError, `expected EpisodeError, got ${error}`);
  assert.equal(error.code, code, error.message);
  return true;
});

test("empty actions reproduce", () => {
  const first = new Episode({ scenarioId: FIRST, seed: 1 });
  const second = new Episode({ scenarioId: FIRST, seed: 1 });
  const steps = runEpisode(first);
  runEpisode(second);
  const [a, b] = [first.record(), second.record()];
  assert.match(a.frames_sha256, /^[0-9a-f]{64}$/);
  assert.equal(a.frames_sha256, b.frames_sha256);
  assert.equal(a.actions_sha256, b.actions_sha256);
  assert.equal(a.scenario_sha256, buildScenario(FIRST, 1).scenarioSha256);
  assert.equal(a.actions.length, first.frames().length);
  assert.equal(a.frames_sha256, sha256Lines(first.frames()));
  assert.equal(a.actions_sha256, sha256Lines(a.actions));
  // With no ego action the ego reaches its exit on the first template at seed 1 (port/suite runBuild: it exits).
  assert.equal(steps.at(-1).end_reason, "goal_reached");
  assert.equal(steps.at(-1).terminated, true);
  // On the exit tick the ego has left the world: no ego, no route, no objects.
  assert.deepEqual([steps.at(-1).obs.ego, steps.at(-1).obs.route, steps.at(-1).obs.objects], [null, null, []]);
});

test("progress_m stays within one tick of cruise travel, across a lane change and the exit tick", () => {
  // Every template at seed 1, plus freeway/exit-queued at seed 2, where the rule layer moves the ego from inner to middle
  // and its route swaps (inner>next -> middle>next). progress_m is never negative and never exceeds cruise_speed_mps x dt.
  let swaps = 0;
  for (const [id, seed] of [...IDS.map(id => [id, 1]), ["freeway/exit-queued", 2]]) {
    const episode = new Episode({ scenarioId: id, seed });
    const dt = buildScenario(id, seed).scenario.manifest.step_ns / 1e9;
    let { obs } = episode.reset();
    while (!episode.ended) {
      const step = episode.step(null);
      const progress = step.reward_terms.progress_m, cruise = obs.route.cruise_speed_mps;
      assert.ok(progress >= -1e-9 && progress <= cruise * dt + 1e-9, `${id} seed ${seed} tick ${step.tick}: ${progress}`);
      if (step.obs.route && step.obs.route.route_lane_ids.join() !== obs.route.route_lane_ids.join()) swaps++;
      obs = step.obs;
    }
  }
  assert.ok(swaps > 0, "no route swap was exercised");
});

test("an empty-action episode steps the same frames as runBuild on every template (seed 1)", () => {
  // Gate for the policy-row peek (episode.mjs): reading the next tick's policy rows must not change the world.
  for (const id of IDS) {
    const episode = new Episode({ scenarioId: id, seed: 1 });
    runEpisode(episode);
    const frames = episode.frames();
    const reference = [];
    runBuild(buildScenario(id, 1), { onFrame: frame => { if (reference.length < frames.length) reference.push(canonicalJson(frame)); } });
    assert.equal(reference.length, frames.length, id);
    frames.forEach((frame, index) => assert.equal(canonicalJson(frame), reference[index], `${id} tick ${index + 1}`));
  }
});

test("replay from actions.jsonl matches", () => {
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  // A capped stretch and a released stretch, so the replayed proposals are not all empty.
  runEpisode(episode, (obs, tick) => (tick < 80 ? { max_speed_mps: 4 } : null));
  const { actions, frames_sha256: expected } = episode.record();
  assert.ok(actions.some(line => line.proposals.length > 0));
  const dir = mkdtempSync(join(tmpdir(), "episode-replay-"));
  try {
    const file = join(dir, "actions.jsonl");
    writeFileSync(file, actions.map(line => `${JSON.stringify(line)}\n`).join(""));
    const lines = readFileSync(file, "utf8").split("\n").filter(Boolean).map(line => JSON.parse(line));
    assert.equal(Episode.replay(FIRST, 1, lines, { scenarioSha256: episode.record().scenario_sha256 }), expected);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("replay refuses a scenario that does not match the recorded scenario_sha256", () => {
  // Final review fix 6: a rebuilt scenario that drifted from the recorded one (another seed, suite or code) must not replay
  // silently to some other frames hash.
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  runEpisode(episode, (obs, tick) => (tick < 80 ? { max_speed_mps: 4 } : null));
  const { actions, scenario_sha256: recorded } = episode.record();
  assert.throws(() => Episode.replay(FIRST, 2, actions, { scenarioSha256: recorded }),
    error => error instanceof EpisodeError && error.code === "scenario_mismatch" && /scenario_sha256/.test(error.message));
  assert.throws(() => Episode.replay(FIRST, 1, actions, { scenarioSha256: "0".repeat(64) }),
    error => error instanceof EpisodeError && error.code === "scenario_mismatch");
  // The recorded hash is required: without it a drifted rebuild could not be told apart.
  assert.throws(() => Episode.replay(FIRST, 1, actions), error => error instanceof EpisodeError && error.code === "protocol");
});

test("speed cap is applied", () => {
  // Ruling P4: within 50 capped ticks the ego speed reaches <= 3 m/s, and from then on it stays <= 3 + 1e-9 while capped.
  // The cap starts once the ego runs above 5 m/s (its cruise speed on this template is 6 m/s), so the core has to brake it.
  const CAP = 3, WINDOW = 50, CAPPED = 100;
  const capped = new Episode({ scenarioId: FIRST, seed: 1 });
  const free = new Episode({ scenarioId: FIRST, seed: 1 });
  let { obs } = capped.reset();
  free.reset();
  while (speedOf(obs) <= 5) {
    ({ obs } = capped.step(null));
    free.step(null);
  }
  const cappedSpeeds = [], freeSpeeds = [];
  for (let index = 0; index < CAPPED; index++) {
    const step = capped.step({ max_speed_mps: CAP });
    assert.equal(step.applied.requested_speed_cap_mps, CAP);
    cappedSpeeds.push(speedOf(step.obs));
    freeSpeeds.push(speedOf(free.step(null).obs));
  }
  assert.ok(cappedSpeeds[0] > CAP, `the first capped tick is already at ${cappedSpeeds[0]}`);
  // Not vacuous: without the cap the ego stays faster than 3 m/s over the same ticks for a while.
  assert.ok(freeSpeeds.slice(0, WINDOW).every(speed => speed > CAP), `uncapped ${freeSpeeds.slice(0, WINDOW)}`);
  const reached = cappedSpeeds.findIndex(speed => speed <= CAP);
  assert.ok(reached >= 0 && reached < WINDOW, `the speed reached the cap at capped tick ${reached}`);
  for (const [index, speed] of cappedSpeeds.entries()) {
    if (index >= reached) assert.ok(speed <= CAP + 1e-9, `capped tick ${index}: ${speed}`);
  }
});

test("ticks are episode-relative and the world tick is reported separately", () => {
  // Spec §5.2: the reset reply is tick 0, time_ns 0, and each step is the current tick + 1. The world tick at which the ego
  // entered (its entry tick, 42 on the first template at seed 1) is reported as world_tick; record() keeps world ticks.
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  const { entryTick } = buildScenario(FIRST, 1).ego;
  const reset = episode.reset();
  assert.deepEqual([reset.tick, reset.time_ns, reset.world_tick], [0, 0, entryTick]);
  assert.deepEqual([episode.tick, episode.worldTick], [0, entryTick]);
  for (let tick = 1; tick <= 3; tick++) {
    const step = episode.step(null);
    assert.deepEqual([step.tick, step.world_tick], [tick, entryTick + tick]);
    assert.deepEqual([episode.tick, episode.worldTick], [tick, entryTick + tick]);
  }
  assert.deepEqual(episode.record().actions.map(line => line.tick), Array.from({ length: entryTick + 3 }, (_, index) => index + 1));
});

test("NaN cap is invalid and does not advance", () => {
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  const { tick } = episode.reset();
  const frames = episode.frames().length;
  for (const action of [{ max_speed_mps: NaN }, { max_speed_mps: -1 }, { max_speed_mps: Infinity }, { max_speed_mps: "3" },
    { throttle: 1 }]) {
    expectEpisodeError("invalid_action", () => episode.step(action));
    assert.equal(episode.tick, tick);
    assert.equal(episode.frames().length, frames);
  }
  const resent = episode.step({ max_speed_mps: 5 });
  assert.equal(resent.tick, tick + 1);
  assert.equal(resent.applied.requested_speed_cap_mps, 5);
});

test("unknown zone is invalid", () => {
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  const { tick, obs } = episode.reset();
  assert.ok(!obs.route.lane_change_options.some(option => option.zone_id === "no-such-zone"));
  expectEpisodeError("invalid_action", () => episode.step({ lane_change_zone_id: "no-such-zone" }));
  assert.equal(episode.tick, tick);
  assert.equal(episode.step(null).tick, tick + 1);
});

test("a listed zone reaches the core and its outcome is reported (freeway/exit-queued)", () => {
  const episode = new Episode({ scenarioId: "freeway/exit-queued", seed: 1 });
  let { obs } = episode.reset();
  while (!obs.route?.lane_change_options.length && !episode.ended) ({ obs } = episode.step(null));
  const [option] = obs.route.lane_change_options;
  const step = episode.step({ lane_change_zone_id: option.zone_id });
  assert.equal(step.applied.lane_change_request.zone_id, option.zone_id);
  assert.ok(["started", "deferred"].includes(step.applied.lane_change_request.status));
  assert.deepEqual(step.rejected, []);
});

test("objects tie-break by id", () => {
  const agent = (id, position_m) => ({ id, type: "car", length_m: 4.63, width_m: 1.78, position_m, yaw_rad: 0,
    velocity_mps: [0, 0, 0], lane_id: "lane", s_m: 0, wait_reason: null });
  const frame = { observation: { tick: 5, signals: {}, agents: [agent("ego", [0, 0, 0]), agent("b", [10, 0, 0]),
    agent("a", [-10, 0, 0]), agent("far", [0, 150, 0]), agent("c", [0, -10, 0])] }, applied_actions: {} };
  const obs = buildObservation({ frame, policyInput: null, egoId: "ego", radiusM: 100, maxObjects: 64 });
  assert.deepEqual(obs.objects.map(row => row.id), ["a", "b", "c"]);
  assert.deepEqual(obs.objects.map(row => row.distance_m), [10, 10, 10]);
  assert.deepEqual(obs.objects[1].relative.position_m, [10, 0, 0]);
  assert.deepEqual(obs.objects[2].relative.position_m, [0, -10, 0]);
  const cut = buildObservation({ frame, policyInput: null, egoId: "ego", radiusM: 100, maxObjects: 2 });
  assert.deepEqual(cut.objects.map(row => row.id), ["a", "b"]);
  assert.equal(obs.route, null);
  assert.equal(frame.observation.agents.length, 5);
  assert.ok(!Object.hasOwn(frame.observation.agents[0], "speed_mps"), "buildObservation does not mutate the frame");
});

test("ego-frame pose is forward, left, up", () => {
  const ego = { id: "ego", type: "car", length_m: 4, width_m: 2, position_m: [1, 1, 0], yaw_rad: Math.PI / 2,
    velocity_mps: [0, 2, 0] };
  const other = { id: "o", type: "motorcycle", length_m: 2, width_m: 1, position_m: [1, 6, 1], yaw_rad: Math.PI,
    velocity_mps: [-3, 0, 0] };
  const frame = { observation: { tick: 1, signals: {}, agents: [ego, other] }, applied_actions: {} };
  const [row] = buildObservation({ frame, policyInput: null, egoId: "ego", radiusM: 100, maxObjects: 64 }).objects;
  const near = (actual, expected) => actual.forEach((value, index) => assert.ok(Math.abs(value - expected[index]) < 1e-12,
    `${actual} vs ${expected}`));
  near(row.relative.position_m, [5, 0, 1]);
  near(row.relative.velocity_mps, [-2, 3, 0]);
  assert.ok(Math.abs(row.relative.yaw_rad - Math.PI / 2) < 1e-12);
});

test("ego that cannot enter ends with engine_error", () => {
  // Synthetic build (ruling P3): twenty cars queue on the ego's start lane ahead of it at its entry tick. The core admits at
  // most one queued arrival per entrance per tick (research/corridor-world.mjs #admit), so a 10-tick cap cannot reach the ego.
  const built = structuredClone(buildScenario(FIRST, 1));
  const { entryTick, route } = built.ego;
  built.limits.entryCapTicks = 10;
  const input = built.schedule.get(entryTick);
  const queued = Array.from({ length: 20 }, (_, index) => ({ id: `blocker-${index}`, type: "car", start_lane_id: route.start_lane_id,
    end_lane_id: route.end_lane_id, desired_mps: 8, entry_front_s_m: corridorVehicleProfile("car").length }));
  input.arrivals = [...queued, ...input.arrivals];
  const episode = new Episode({ build: built });
  expectEpisodeError("engine_error", () => episode.reset());
  assert.equal(episode.ended, true);
  assert.equal(episode.endReason, "engine_error");
  // The episode tick of a failed reset is 0 (the episode never started); the world tick is where the wait stopped.
  assert.deepEqual([episode.tick, episode.worldTick], [0, entryTick + built.limits.entryCapTicks]);
  assert.equal(episode.frames().length, entryTick + built.limits.entryCapTicks);
  assert.equal(new EpisodeError("engine_error", "x").fatal, true);
});

test("a core rejection is engine_rejected_step and leaves the tick unchanged", () => {
  // Synthetic build (ruling P3): two ticks after the ego enters, the schedule sends an arrival with no route between its
  // lanes. The boundary parse accepts its fields; the core's step validation rejects it (research/corridor-world.mjs, "No
  // route for ...") and keeps the whole batch at the original tick.
  const built = structuredClone(buildScenario(FIRST, 1));
  const { entryTick, route } = built.ego;
  const input = built.schedule.get(entryTick + 2) ?? { target_tick: entryTick + 2 };
  input.arrivals = [...(input.arrivals ?? []), { id: "no-route", type: "car", start_lane_id: route.end_lane_id,
    end_lane_id: route.start_lane_id, desired_mps: 8, entry_front_s_m: corridorVehicleProfile("car").length }];
  built.schedule.set(entryTick + 2, input);
  const episode = new Episode({ build: built });
  episode.reset();
  episode.step(null);
  const frames = episode.frames().length;
  assert.throws(() => episode.step({ max_speed_mps: 5 }), error => error instanceof EpisodeError &&
    error.code === "engine_rejected_step" && error.fatal === false && /no route/i.test(error.message));
  assert.equal(episode.tick, 1);
  assert.equal(episode.worldTick, entryTick + 1);
  assert.equal(episode.frames().length, frames);
  assert.equal(episode.ended, false);
  // With no ego proposal the scheduled input alone was rejected: no resend can fix that, so it is a fatal engine_error.
  assert.throws(() => episode.step(null), error => error instanceof EpisodeError && error.code === "engine_error" &&
    error.fatal === true && /no route/i.test(error.message));
  assert.deepEqual([episode.ended, episode.endReason, episode.tick], [true, "engine_error", 1]);
  // The same rejection inside reset's entry wait is the server's own schedule failing, so it is a fatal engine_error.
  const early = structuredClone(buildScenario(FIRST, 1));
  early.schedule.set(entryTick - 1, { ...(early.schedule.get(entryTick - 1) ?? { target_tick: entryTick - 1 }),
    arrivals: [...(early.schedule.get(entryTick - 1)?.arrivals ?? []), { ...input.arrivals.at(-1) }] });
  const resetting = new Episode({ build: early });
  assert.throws(() => resetting.reset(), error => error instanceof EpisodeError && error.code === "engine_error" &&
    error.fatal === true && /no route/i.test(error.message));
  assert.equal(resetting.ended, true);
  assert.equal(resetting.endReason, "engine_error");
});

test("step after end is a protocol error", () => {
  // Ruling P5: the code is episode_ended and it is not fatal (the client may reset).
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  runEpisode(episode);
  const { tick } = episode;
  assert.throws(() => episode.step(null), error => error instanceof EpisodeError && error.code === "episode_ended" &&
    error.fatal === false);
  assert.equal(episode.tick, tick);
  // A reset starts the episode again.
  const again = episode.reset();
  assert.deepEqual([again.tick, again.world_tick], [0, buildScenario(FIRST, 1).ego.entryTick]);
});

test("reset returns the map and an observation with the ego route", () => {
  const episode = new Episode({ scenarioId: "freeway/exit-queued", seed: 1 });
  const { tick, world_tick: worldTick, time_ns: timeNs, obs, map, scenarioSha256 } = episode.reset();
  const built = buildScenario("freeway/exit-queued", 1);
  assert.equal(scenarioSha256, built.scenarioSha256);
  assert.deepEqual([tick, timeNs, worldTick], [0, 0, built.ego.entryTick]);
  assert.deepEqual(map.lanes.map(lane => lane.id), built.scenario.map.lanes.map(lane => lane.id));
  for (const lane of map.lanes) for (const key of ["centerline_m", "width_m", "successors", "allowed_types"]) assert.ok(key in lane);
  assert.deepEqual(map.lane_change_zones, built.scenario.map.lane_change_zones);
  assert.equal(obs.ego.id, "ego");
  assert.deepEqual(obs.route.route_lane_ids.slice(0, 1), [built.ego.route.start_lane_id]);
  assert.ok(Number.isFinite(obs.route.cruise_speed_mps));
  for (let index = 1; index < obs.objects.length; index++) assert.ok(obs.objects[index - 1].distance_m <= obs.objects[index].distance_m);
});

test("time_limit carries runBuild's non-exit reason (pedestrian/early-red, dev seed 106)", () => {
  // port/suite/suite.test.mjs: at this seed the ego waits at the town signal's final red until the run ends.
  const episode = new Episode({ scenarioId: "pedestrian/early-red", seed: 106 });
  const steps = runEpisode(episode);
  const last = steps.at(-1);
  assert.equal(last.truncated, true);
  assert.equal(last.end_reason, "time_limit");
  assert.equal(last.end_detail, runBuild(buildScenario("pedestrian/early-red", 106)).reason);
});

test("ego_blocked after 180 s without 1 m of progress", () => {
  // The first template runs 3600 ticks (port/suite: limits.durationTicks); the ego is held at 0 m/s by its own cap.
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  const { tick, world_tick: start } = episode.reset();
  assert.equal(tick, 0);
  let step;
  do step = episode.step({ max_speed_mps: 0 }); while (!episode.ended);
  assert.equal(step.end_reason, "ego_blocked");
  assert.equal(step.truncated, true);
  // The ego is stopped within a few ticks of entry, so the 1800-tick window (180 s at 0.1 s) closes soon after start + 1800.
  assert.ok(step.tick >= 1800 && step.tick < 1900, `blocked at episode tick ${step.tick}`);
  assert.equal(step.world_tick, start + step.tick);
  assert.match(step.end_detail, /180 s/);
});

test("frames_sha256 matches across the JS and native cores", { skip: !process.env.JUNCTION_NATIVE_CORE &&
  "Set JUNCTION_NATIVE_CORE to the built addon" }, () => {
  const script = `
    import { Episode } from ${JSON.stringify(new URL("./episode.mjs", import.meta.url).href)};
    const episode = new Episode({ scenarioId: ${JSON.stringify(FIRST)}, seed: 1 });
    episode.reset();
    while (!episode.ended) episode.step(episode.tick < 80 ? { max_speed_mps: 4 } : null);
    console.log(episode.record().frames_sha256);`;
  const js = spawnSync(process.execPath, ["--input-type=module", "-e", script], { encoding: "utf8",
    env: { ...process.env, JUNCTION_NATIVE_CORE: "" } });
  assert.equal(js.status, 0, js.stderr);
  const episode = new Episode({ scenarioId: FIRST, seed: 1 });
  runEpisode(episode, (obs, tick) => (tick < 80 ? { max_speed_mps: 4 } : null));
  assert.equal(episode.record().frames_sha256, js.stdout.trim());
});
