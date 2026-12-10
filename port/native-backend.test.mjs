// Runs one short episode per backend (JS CorridorWorld and the C++ core) on a small synthetic two-lane package. Skipped unless
// JUNCTION_CORE_CLI names a built junction_core_cli.
import assert from "node:assert/strict";
import test from "node:test";

import { Episode, EpisodeError } from "./episode.mjs";
import { NativeEpisode, nativeCliPath } from "./native-backend.mjs";
import { handleMessage, initialState } from "./protocol.mjs";
import { createPlanner as createCap } from "./planners/cap.mjs";
import { buildScenario as buildV1 } from "./suite/v1/index.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";

// Two straight 300 m lanes, a slow lead car 60 m ahead of the ego on "main" and a 30-tick entry for the ego. The zone lets the ego
// ask for the "adjacent" lane.
function synthetic() {
  const duration = 800;
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "native-backend-test", site_id: "synthetic-two-lane",
      coordinate_frame: { axes: "ENU" }, step_ns: 100_000_000, duration_ticks: duration,
      closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", external_flow: true,
        boundary_exchange: "synchronous-v1" }, source: { dataset: "synthetic", recording_id: "native-backend-test" } },
    map: { topology_version: "connected-3d-v1",
      lanes: ["main", "adjacent"].map((id, index) => ({ id, centerline_m: [[0, index * 3.5, 0], [300, index * 3.5, 0]], width_m: 3.5,
        successors: [], allowed_types: ["car"] })),
      movements: [], stop_lines: [], signal_groups: [],
      lane_change_zones: [{ id: "window", source_lane_id: "main", target_lane_id: "adjacent", source_s_m: [60, 240], target_s_m: [60, 240],
        allowed_types: ["car"], source: "synthetic" }] },
    arrivals: [],
  };
  const schedule = new Map([
    [1, { target_tick: 1, arrivals: [{ id: "lead", type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 60,
      desired_mps: 6, entry_speed_mps: 6 }] }],
    [30, { target_tick: 30, arrivals: [{ id: "ego", type: "car", start_lane_id: "main", end_lane_id: "main", entry_front_s_m: 10,
      desired_mps: 12, entry_speed_mps: 10 }] }],
  ]);
  return { scenario, schedule, ego: { id: "ego", entryTick: 30, route: { start_lane_id: "main", end_lane_id: "main" } },
    limits: { durationTicks: duration, egoBlockedS: 180, entryCapTicks: 600 }, scenarioSha256: "0".repeat(64) };
}

function run(options, choose = () => null) {
  const episode = new Episode({ build: synthetic(), ...options });
  let result = episode.reset();
  const first = result;
  const steps = [];
  while (!episode.ended) steps.push(result = episode.step(choose(result.obs, steps.length)));
  return { episode, first, steps };
}

test("backend selection", { skip }, () => {
  assert.equal(nativeCliPath({ backend: "js" }), null);
  assert.equal(nativeCliPath({ backend: "cpp" }), CLI);
  assert.equal(nativeCliPath({}), process.env.JUNCTION_PORT_BACKEND === "cpp" ? CLI : null);
  assert.throws(() => nativeCliPath({ backend: "gpu" }), EpisodeError);
});

for (const backend of ["js", "cpp"]) {
  test(`${backend}: a short episode finishes and reports the ego`, { skip }, () => {
    const { episode, first, steps } = run({ backend }, () => ({ max_speed_mps: 8 }));
    assert.equal(first.obs.ego.id, "ego");
    assert.equal(first.tick, 0);
    assert.ok(first.obs.objects.some(object => object.id === "lead"), "the lead car is an object");
    assert.ok(first.obs.route.lane_change_options.some(option => option.zone_id === "window"));
    assert.ok(episode.ended);
    const last = steps.at(-1);
    assert.equal(last.end_reason, "goal_reached");
    assert.equal(last.obs.ego, null);
    assert.ok(steps.slice(0, -1).every(step => step.obs.ego.id === "ego"));
    assert.ok(steps.slice(5, -5).every(step => step.obs.ego.speed_mps <= 8.05), "the speed cap holds");
    assert.equal(steps[10].applied.requested_speed_cap_mps, 8);
    const record = episode.record();
    assert.equal(record.actions.length, episode.frames().length);
    assert.match(record.frames_sha256, /^[0-9a-f]{64}$/);
  });
}

test("cpp: ego controls and lane change request", { skip }, () => {
  const { steps } = run({ backend: "cpp" }, (obs, index) => (index < 20 ? { target_speed_mps: 3 } :
    index < 60 ? { lane_change_zone_id: "window", max_speed_mps: 9 } : null));
  assert.equal(steps[5].applied.requested_target_speed_mps, 3);
  assert.ok(Math.abs(steps[19].obs.ego.speed_mps - 3) < 1.5, `ego speed ${steps[19].obs.ego.speed_mps}`);
  assert.equal(steps[30].applied.lane_change_request?.zone_id, "window");
  assert.equal(steps.at(-1).end_reason, "goal_reached");
});

test("cpp: invalid actions and unsupported scenarios fail clearly", { skip }, () => {
  const episode = new Episode({ build: synthetic(), backend: "cpp" });
  episode.reset();
  for (const action of [{ speed: 3 }, { max_speed_mps: -1 }, { lane_change_zone_id: "nowhere" }, { acceleration_mps2: 1, max_speed_mps: 3 }]) {
    assert.throws(() => episode.step(action), error => error instanceof EpisodeError && error.code === "invalid_action");
  }
  assert.equal(episode.tick, 0);
  episode.close();
  const build = synthetic();
  build.scenario.map.geometric_movement_clearance = true;
  assert.throws(() => new Episode({ build, backend: "cpp" }).reset(),
    error => error instanceof EpisodeError && error.code === "unsupported" && /geometric_movement_clearance/.test(error.message));
});

test("cpp: the stdio protocol takes options.backend", { skip }, () => {
  const engine = { source_sha256: "0", native_core_sha256: null, node: process.version };
  let { state } = handleMessage(initialState({ engine, createEpisode: options => new Episode({ ...options, build: synthetic() }) }),
    { type: "hello", protocol_version: "1.0" });
  const reply = handleMessage(state, { type: "reset", scenario_id: "x", seed: 1, options: { backend: "cpp" } });
  assert.equal(reply.reply.type, "observation", JSON.stringify(reply.reply));
  state = reply.state;
  const step = handleMessage(state, { type: "step", tick: 1, action: { max_speed_mps: 5 } });
  assert.equal(step.reply.type, "step_result");
  state.episode.close();
});

test("cpp: driving the ego into the slow lead ends the episode with ego_collision", { skip }, () => {
  const { episode, steps } = run({ backend: "cpp" }, () => ({ target_speed_mps: 20 }));
  const last = steps.at(-1);
  assert.ok(episode.ended);
  assert.equal(last.end_reason, "ego_collision");
  assert.equal(last.terminated, true);
  assert.match(last.end_detail, /^ego_collision: .* with lead at /);
  assert.ok(last.events.some(event => event.type === "contact"));
});

test("cpp: a creep kiss keeps the episode open and the sixth consecutive touch ends it", { skip }, t => {
  const build = synthetic();
  const lead = build.schedule.get(1).arrivals[0];
  Object.assign(lead, { desired_mps: 0.01, entry_speed_mps: 0 });
  const ego = build.schedule.get(30).arrivals[0];
  Object.assign(ego, { entry_front_s_m: 52.5, entry_speed_mps: 0 });
  const episode = new Episode({ build, backend: "cpp" });
  t.after(() => episode.close());
  episode.reset();

  const touches = [];
  let step;
  for (let i = 0; i < 80 && !episode.ended; ++i) {
    step = episode.step({ target_speed_mps: 0.5 });
    const touch = step.events.find(event => event.type === "tolerated_touch");
    if (touch) {
      touches.push(step.world_tick);
      assert.equal(touch.condition, "creep_kiss");
      assert.deepEqual(touch.agent_ids, ["ego", "lead"]);
      assert.equal(touch.tick, step.world_tick);
      assert.ok(touch.penetration_m > 0 && touch.penetration_m <= 0.15);
      assert.ok(touch.normal_speed_mps > 0 && touch.normal_speed_mps <= 1);
      assert.equal(step.terminated, false);
      assert.equal(step.end_reason, null);
    }
  }
  assert.equal(touches.length, 5);
  assert.ok(touches.every((tick, index) => tick === touches[0] + index));
  assert.ok(episode.ended);
  assert.equal(step.terminated, true);
  assert.equal(step.end_reason, "ego_collision");
  assert.equal(step.world_tick, touches.at(-1) + 1);
  assert.ok(step.events.some(event => event.type === "contact"));
});

// --- lateral_target_m (G32 v0.3 Task 10) -------------------------------------------------------------------------------------------
const LATERAL_ONLY = { version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true };

function lateralBuild(interaction = LATERAL_ONLY) {
  const build = synthetic();
  build.schedule.delete(1); // no slow lead: the ego drives free
  if (interaction) build.scenario.manifest.closed_loop.interaction = structuredClone(interaction);
  return build;
}

test("cpp: lateral_target_m steers the ego, rate limited, and the observation and applied rows report it", { skip }, t => {
  const episode = new Episode({ build: lateralBuild(), backend: "cpp" });
  t.after(() => episode.close());
  const first = episode.reset();
  assert.equal(first.obs.ego.lateral_offset_m, 0, "no lateral state yet: offset 0");
  assert.equal(first.obs.ego.heading_rad, first.obs.ego.yaw_rad);
  const steps = [];
  for (let index = 0; index < 90; ++index) steps.push(episode.step(index < 50 ? { lateral_target_m: 1.0 } : null));
  assert.equal(steps[0].applied.requested_lateral_offset_m, 1);
  assert.equal(steps[0].applied.lateral_rate_limited, true, "a 1 m step demand exceeds the lateral speed cap");
  assert.equal(steps[49].applied.lateral_rate_limited, false);
  const offsets = steps.map(step => step.obs.ego.lateral_offset_m);
  assert.ok(Math.abs(offsets[49] - 1) < 0.02, `offset ${offsets[49]}`);
  assert.ok(Math.max(...offsets) < 1.05, "no overshoot");
  for (let index = 1; index < 50; ++index) assert.ok(Math.abs(offsets[index] - offsets[index - 1]) / 0.1 <= 1.5, "lateral speed under the steering limit");
  assert.ok(steps[20].obs.ego.heading_rad > 0, "heading turns toward the target (left is positive)");
  assert.ok(Math.abs(steps[20].obs.ego.position_m[1] - offsets[20]) < 0.02, "the pose is the lane centreline plus the offset");
  assert.equal(steps[60].applied.requested_lateral_offset_m, null, "the row is omitted when the command stops");
  assert.ok(Math.abs(offsets.at(-1)) < 0.05, `returned to the centre: ${offsets.at(-1)}`);
});

test("cpp: lateral_target_m without interaction.lateral is accepted and ignored by the core", { skip }, t => {
  const episode = new Episode({ build: lateralBuild(null), backend: "cpp" });
  t.after(() => episode.close());
  episode.reset();
  const step = episode.step({ lateral_target_m: 1.0 });
  assert.equal(step.applied.requested_lateral_offset_m, null);
  assert.equal(step.applied.lateral_offset_m, null);
  assert.equal(step.obs.ego.lateral_offset_m, 0);
});

test("lateral_target_m is checked by the backend and by the protocol", { skip }, () => {
  const episode = new Episode({ build: lateralBuild(), backend: "cpp" });
  episode.reset();
  for (const value of [Number.NaN, "1", null, 8, -7.5]) {
    assert.throws(() => episode.step({ lateral_target_m: value }), error => error instanceof EpisodeError && error.code === "invalid_action", String(value));
  }
  assert.equal(episode.tick, 0);
  episode.close();

  const engine = { source_sha256: "0", native_core_sha256: null, node: process.version };
  const open = backend => {
    const { state } = handleMessage(initialState({ engine, createEpisode: options => new Episode({ ...options, build: lateralBuild() }) }), { type: "hello", protocol_version: "1.0" });
    return handleMessage(state, { type: "reset", scenario_id: "x", seed: 1, options: { backend } });
  };
  const cpp = open("cpp");
  assert.equal(cpp.reply.type, "observation", JSON.stringify(cpp.reply));
  assert.deepEqual(cpp.reply.action_space.fields.lateral_target_m, { type: "number", minimum: -7, maximum: 7, unit: "m", native_only: true,
    requires: "closed_loop.interaction.lateral", omitted: "steer back to the lane centreline" });
  assert.ok(cpp.reply.action_space.fields.max_speed_mps, "the L0 fields stay");
  const bad = handleMessage(cpp.state, { type: "step", tick: 1, action: { lateral_target_m: 9 } });
  assert.deepEqual([bad.reply.type, bad.reply.code, bad.reply.fatal, bad.reply.tick], ["error", "invalid_action", false, 0]);
  const worse = handleMessage(bad.state, { type: "step", tick: 1, action: { lateral_target_m: "left" } });
  assert.deepEqual([worse.reply.type, worse.reply.code, worse.reply.fatal], ["error", "invalid_action", false]);
  const good = handleMessage(worse.state, { type: "step", tick: 1, action: { lateral_target_m: 0.5 } });
  assert.equal(good.reply.type, "step_result");
  assert.equal(good.reply.applied.requested_lateral_offset_m, 0.5);
  assert.equal(good.reply.obs.ego.lateral_offset_m !== undefined, true);
  good.state.episode.close();

  const js = open("js");
  assert.equal(js.reply.type, "observation", JSON.stringify(js.reply));
  assert.equal(js.reply.action_space.fields.lateral_target_m, undefined, "the JS world does not offer it");
  const refused = handleMessage(js.state, { type: "step", tick: 1, action: { lateral_target_m: 0.5 } });
  assert.deepEqual([refused.reply.type, refused.reply.code, refused.reply.fatal, refused.reply.tick], ["error", "invalid_action", false, 0]);
  assert.match(refused.reply.message, /needs the C\+\+ backend/);
});

// v0.5 Task 6: the three small NativeEpisode options (retain, longRun, pid). The six pinned values are the Task 0 baseline
// (docs/superpowers/research/2026-12-09-v05-baseline.md): the first three v1 templates, seed 1, B-RULE (the empty L0 action).
const BASELINE = [
  ["arterial-filtering/mixed-queued", 543, "6c8d933cefbe750f5e32c98d790ae93789b664e5a79576ffe5cb2b8902c970be",
    "9ee8f779c9c38dcd95c2c14333742d72187972512507852b725dc6d88552f448"],
  ["arterial-filtering/straight-street", 834, "f9328b523dedd5dc1e6e7070d24231a3a90efde58ae957708e5a54ce2700b84a",
    "8f2bc291c4c6e23047489ec7420eb588c9441bb79013de751c830438b9bd1483"],
  ["two-stage-left/cross-traffic", 105, "dd611e716c5eed7921d1cbe0d842141e07827139f47d3999061f963e50f7bb8f",
    "35fcc58918425b52ee88acb2b141fd0a847abe9de36da76df84fa6462ac1e6a7"],
];
// v10: the pins are the pre-v10 behaviour; arterial-filtering/mixed-queued has motorcycles and hand-written filtering zones, which the default (derived zones, hand-written
// seams that now start for cars) changes. These tests are about the options, not the lateral behaviour: they run with the switch off.
const motoOff = build => { build.scenario.manifest.closed_loop = { ...build.scenario.manifest.closed_loop, motorcycle_lateral: "off" }; return build; };
function runToEnd(options) {
  const episode = new NativeEpisode({ backend: "cpp", ...options });
  episode.reset();
  let steps = 0;
  while (!episode.ended) { episode.step(null); steps += 1; }
  const out = { steps, record: episode.record(), frames: episode.frames(), endReason: episode.endReason };
  episode.close();
  return out;
}

test("v05 NativeEpisode default options give the same frames_sha256, actions_sha256 and record as before", { skip }, () => {
  for (const [id, steps, framesSha, actionsSha] of BASELINE) {
    const build = () => motoOff(buildV1(id, 1));
    const plain = runToEnd({ build: build() });
    assert.equal(plain.steps, steps, id);
    assert.equal(plain.endReason, "goal_reached");
    assert.equal(plain.record.frames_sha256, framesSha, `${id} frames_sha256`);
    assert.equal(plain.record.actions_sha256, actionsSha, `${id} actions_sha256`);
    // Writing the defaults out changes nothing: frames() and record() are equal bit for bit.
    const explicit = runToEnd({ build: build(), retain: true, longRun: false });
    assert.deepEqual(explicit.record, plain.record, `${id} record`);
    assert.deepEqual(explicit.frames, plain.frames, `${id} frames`);
    assert.equal(explicit.record.actions.length, plain.frames.length);
  }
});

test("v05 NativeEpisode retain false returns no frames, keeps the same hashes and still observes", { skip }, () => {
  for (const [id, steps, framesSha, actionsSha] of BASELINE) {
    const episode = new NativeEpisode({ build: motoOff(buildV1(id, 1)), backend: "cpp", retain: false });
    let result = episode.reset();
    assert.ok(result.obs.ego, "the first observation has the ego");
    let count = 0, seenEgo = 0;
    while (!episode.ended) { result = episode.step(null); count += 1; if (result.obs.ego) seenEgo += 1; }
    assert.equal(count, steps);
    assert.ok(seenEgo >= steps - 1, "observations keep working without retained frames");
    assert.deepEqual(episode.frames(), []);
    const record = episode.record();
    assert.deepEqual(record.actions, []);
    assert.equal(record.frames_sha256, framesSha, id);
    assert.equal(record.actions_sha256, actionsSha, id);
    assert.ok(episode.latest?.observation, "the latest frame stays available");
    episode.close();
  }
});

test("v05 NativeEpisode step with extra is rejected unless longRun is true", { skip }, () => {
  const plain = new NativeEpisode({ build: synthetic(), backend: "cpp" });
  plain.reset();
  assert.throws(() => plain.step(null, { extra: { retire: ["lead"] } }), error => error instanceof EpisodeError && error.code === "protocol");
  assert.equal(plain.tick, 0, "the rejected call does not advance the tick");
  assert.equal(plain.pid > 0, true, "pid is the child process id");
  plain.close();
  // Without the closed_loop.long_run block the core refuses a retire key (native/core/world/stream.cpp), so longRun alone does not enable it;
  // an arrivals extra is merged into the line and is part of the action hash.
  const withExtra = new NativeEpisode({ build: synthetic(), backend: "cpp", longRun: true });
  withExtra.reset();
  const base = new NativeEpisode({ build: synthetic(), backend: "cpp", longRun: true });
  base.reset();
  const arrival = { id: "extra-1", type: "car", start_lane_id: "adjacent", end_lane_id: "adjacent", entry_front_s_m: 20, desired_mps: 5, entry_speed_mps: 5 };
  withExtra.step(null, { extra: { arrivals: [arrival] } });
  base.step(null);
  assert.ok(withExtra.latest.observation.agents.some(agent => agent.id === "extra-1") ||
    withExtra.latest.boundary.requested.some(row => row.id === "extra-1"), "the extra arrival reached the core");
  assert.notEqual(withExtra.record().actions_sha256, base.record().actions_sha256, "the extra input is hashed");
  withExtra.close(); base.close();
});

// v0.5 fix 1 (B-CAP on the C++ backend): obs.route.cruise_speed_mps is the ego's own desired speed, as on the JS backend (research/corridor-world.mjs:4504, `cruise_speed_mps: agent.cruise`,
// and agent.cruise is the `desired_mps` of the ego's arrival, corridor-world.mjs:481). The native backend left it null, so B-CAP's cap 0.8 x null was 0 and the ego never moved.
test("v05 fix1 the native observation carries the ego's desired speed as route.cruise_speed_mps, the same value the JS backend reports", { skip }, () => {
  const seen = {};
  for (const backend of ["js", "cpp"]) {
    const { steps, first } = run({ backend }, () => ({ max_speed_mps: 8 }));
    seen[backend] = [first.obs.route.cruise_speed_mps, ...steps.filter(step => step.obs.route).map(step => step.obs.route.cruise_speed_mps)];
  }
  assert.equal(seen.cpp[0], 12, "the synthetic ego asks for desired_mps 12");
  // The two backends step differently (the C++ core and the JS corridor world have different car following), so the episodes differ in length: the value is the same constant in every observation of both.
  assert.deepEqual([...new Set(seen.cpp)], [12]);
  assert.deepEqual([...new Set(seen.js)], [12]);
});

test("v05 fix1 B-CAP on the C++ backend drives to the goal instead of stopping at 0.8 x null", { skip }, () => {
  const planner = createCap();
  const episode = new Episode({ build: synthetic(), backend: "cpp" });
  let result = episode.reset();
  while (!episode.ended) result = episode.step(planner.act(result.obs));
  assert.equal(episode.record().actions.length > 100, true);
  assert.equal(result.end_reason, "goal_reached");
  assert.ok(result.reward_terms !== undefined);
  episode.close?.();
});

test("v05 fix1 B-CAP on the C++ backend reaches the goal on suite templates, with a cap of 0.8 x the ego's desired speed", { skip }, () => {
  for (const [id, steps] of [["arterial-filtering/straight-street", 834], ["two-stage-left/cross-traffic", 105]]) {
    const planner = createCap();
    const episode = new NativeEpisode({ build: buildV1(id, 1), backend: "cpp" });
    let result = episode.reset();
    const cruise = result.obs.route.cruise_speed_mps;
    assert.ok(Number.isFinite(cruise) && cruise > 0, `${id}: cruise_speed_mps ${cruise}`);
    let capped = 0;
    while (!episode.ended) {
      result = episode.step(planner.act(result.obs));
      if (result.applied.requested_speed_cap_mps !== null) { assert.equal(result.applied.requested_speed_cap_mps, 0.8 * cruise); capped += 1; }
    }
    assert.equal(result.end_reason, "goal_reached", id);
    assert.ok(capped > 10, `${id}: ${capped} capped steps of ${steps} (a template with the ego slower than the cap ends sooner than the baseline)`);
    episode.close();
  }
});

// The freeway templates (port/suite/freeway) put the ego's arrival in `scenario.arrivals`, not in the per-tick schedule: the cruise speed has to be found there too.
test("v05 fix1 the ego's cruise speed is found in scenario.arrivals as well (freeway templates), and B-CAP drives there", { skip }, async () => {
  const { buildScenario: buildFreeway } = await import("./suite/freeway/index.mjs");
  for (const id of ["freeway/f3-lane-drop", "freeway/f2-exit-weave"]) {
    const episode = new NativeEpisode({ build: buildFreeway(id, 1), backend: "cpp" });
    let result = episode.reset();
    const cruise = result.obs.route.cruise_speed_mps;
    assert.ok(Number.isFinite(cruise) && cruise > 20, `${id}: cruise_speed_mps ${cruise}`);
    const planner = createCap();
    while (!episode.ended) result = episode.step(planner.act(result.obs));
    assert.equal(episode.endReason, "goal_reached", id);
    episode.close();
  }
});
