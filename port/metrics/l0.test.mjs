import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import test from "node:test";

import { canonicalJson } from "../../studio/lab/provenance.mjs";
import { Episode, RUN_OUT_CAP_FACTOR, extendSignalPlan } from "../episode.mjs";
import { runBuild } from "../suite/run.mjs";
import { buildScenario, listScenarios } from "../suite/index.mjs";
import { METRIC_DEFINITIONS, METRIC_VERSION, computeL0Metrics, countLaneChanges, countStops, lateralClearance } from "./l0.mjs";

const IDS = listScenarios().map(row => row.id);
const FIRST_F1 = listScenarios().find(row => row.family === "F1").id;
const EGO = "ego";
const NAMES = ["progress_m", "travel_time_s", "stop_count", "mean_speed_mps", "follower_delay_veh_s",
  "min_lateral_clearance_two_wheeler_m", "lane_change_requested", "lane_change_started", "lane_change_deferred", "ttc_min_s",
  "at_fault_collisions", "drivable_area", "driving_direction", "speed_limit"];
const STRUCTURAL = ["ttc_min_s", "at_fault_collisions", "drivable_area", "driving_direction", "speed_limit"];

function run(id, seed, act = () => null) {
  const episode = new Episode({ scenarioId: id, seed });
  let result = episode.reset();
  const steps = [];
  while (!episode.ended) {
    result = episode.step(act(result.obs));
    steps.push(result);
  }
  return { episode, steps };
}
const byName = metrics => Object.fromEntries(metrics.map(metric => [metric.name, metric]));
const sha256Lines = rows => {
  const hash = createHash("sha256");
  for (const row of rows) hash.update(`${canonicalJson(row)}\n`);
  return hash.digest("hex");
};

test("the panel has exactly the fourteen L0 metrics, versioned", () => {
  assert.equal(METRIC_VERSION, "l0-0.1.0");
  const { episode } = run(IDS[0], 1);
  const metrics = computeL0Metrics({ frames: episode.frames(), egoId: EGO, reference: episode.frames() });
  assert.deepEqual(metrics.map(metric => metric.name), NAMES);
  assert.deepEqual(METRIC_DEFINITIONS.map(metric => metric.name), NAMES);
  for (const metric of metrics) {
    assert.ok(["under_validation", "structural_na"].includes(metric.calibration), metric.name);
    assert.ok(metric.value === null || Number.isFinite(metric.value), metric.name);
  }
});

test("reference episode has zero follower delay", () => {
  const { episode } = run(FIRST_F1, 1);
  const frames = episode.frames();
  const runOut = Episode.runOut(buildScenario(FIRST_F1, 1), episode.record().actions);
  const window = byName(computeL0Metrics({ frames, egoId: EGO, reference: frames }));
  const full = byName(computeL0Metrics({ frames, egoId: EGO, reference: frames, runOut: { frames: runOut, reference: runOut } }));
  assert.equal(window.follower_delay_veh_s.value, 0);
  assert.equal(full.follower_delay_veh_s.value, 0);
  assert.ok(full.follower_delay_veh_s.detail.counted > 0, "the run-out counts completed vehicles");
  assert.equal(full.follower_delay_veh_s.detail.window, "run_out");
});

test("capping ego at 3 m/s produces positive follower delay", () => {
  const build = buildScenario(FIRST_F1, 1);
  const reference = run(FIRST_F1, 1).episode;
  const capped = run(FIRST_F1, 1, () => ({ max_speed_mps: 3 })).episode;
  const runOut = { frames: Episode.runOut(build, capped.record().actions), reference: Episode.runOut(build, reference.record().actions) };
  const metrics = byName(computeL0Metrics({ frames: capped.frames(), egoId: EGO, reference: reference.frames(), runOut }));
  assert.ok(metrics.follower_delay_veh_s.value > 0, `follower delay ${metrics.follower_delay_veh_s.value}`);
  assert.equal(metrics.follower_delay_veh_s.unit, "veh·s");
  // The capped ego is slower than the rule-driven one.
  const free = byName(computeL0Metrics({ frames: reference.frames(), egoId: EGO, reference: reference.frames() }));
  assert.ok(metrics.travel_time_s.value > free.travel_time_s.value);
  assert.ok(metrics.mean_speed_mps.value <= 3 + 1e-9);
});

// B-CV (port/planners/cv.mjs) through one episode, with the reference and both run-outs, as port/bench.mjs runs it.
function followerDelayOf(id, seed, act) {
  const build = buildScenario(id, seed);
  const reference = run(id, seed).episode;
  const candidate = run(id, seed, act).episode;
  const runOut = { frames: Episode.runOut(build, candidate.record().actions),
    reference: Episode.runOut(build, reference.record().actions) };
  return { build, runOut, delay: byName(computeL0Metrics({ frames: candidate.frames(), egoId: EGO, reference: reference.frames(),
    runOut })).follower_delay_veh_s };
}
const constantVelocity = () => {
  let cap = null;
  return obs => ({ max_speed_mps: cap ??= obs.ego.speed_mps > 0 ? obs.ego.speed_mps : obs.route.cruise_speed_mps });
};

test("the run-out lets traffic clear: freeway B-CV seed 1 has a positive, uncensored delay", () => {
  // Fix round 1. With the run-out stopping at the scenario duration this was -5.3 veh·s: the most delayed followers finished
  // only in the reference and were dropped.
  const { build, runOut, delay } = followerDelayOf("freeway/exit-queued", 1, constantVelocity());
  assert.ok(delay.value > 0, `follower delay ${delay.value}`);
  assert.equal(delay.detail.censored_n, 0);
  assert.equal(delay.detail.truncated, false);
  const duration = build.limits.durationTicks;
  for (const frames of [runOut.frames, runOut.reference]) {
    assert.ok(frames.length > duration && frames.length < RUN_OUT_CAP_FACTOR * duration, `run-out ${frames.length} ticks`);
  }
});

test("followers still unfinished at the run-out cap are censored with a lower bound", () => {
  // freeway/exit-queued, dev seed 4, B-CV: one follower finishes in the reference run-out but not by the cap (2 x 600 ticks)
  // in the candidate's (probed).
  const { runOut, delay } = followerDelayOf("freeway/exit-queued", 4, constantVelocity());
  assert.equal(runOut.frames.length, RUN_OUT_CAP_FACTOR * 600);
  assert.ok(delay.detail.censored_n >= 1);
  assert.ok(delay.detail.reference_only >= 1);
  assert.ok(delay.detail.censored_lower_bound_veh_s > 0);
  assert.equal(delay.detail.truncated, true);
  // The reference against itself compares every follower: nothing is cut off.
  const self = byName(computeL0Metrics({ frames: runOut.reference, egoId: EGO, reference: runOut.reference,
    runOut: { frames: runOut.reference, reference: runOut.reference } })).follower_delay_veh_s;
  assert.deepEqual([self.detail.censored_n, self.detail.truncated, self.value], [0, false, 0]);
});

test("run-out frames continue the recorded episode without changing its hashes", () => {
  const { episode } = run(IDS[0], 1);
  const build = buildScenario(IDS[0], 1);
  const record = episode.record();
  const frames = Episode.runOut(build, record.actions);
  const duration = build.limits.durationTicks;
  assert.ok(frames.length >= duration && frames.length <= RUN_OUT_CAP_FACTOR * duration);
  assert.equal(sha256Lines(frames.slice(0, record.actions.length)), record.frames_sha256);
  assert.equal(episode.record().frames_sha256, record.frames_sha256);
  assert.equal(episode.frames().length, record.actions.length);
  // The extended duration and signal plan leave every frame before the duration tick as runBuild steps it; on that tick only
  // done / end_reason differ.
  const plain = [];
  runBuild(build, { onFrame: frame => plain.push(frame) });
  const empty = Episode.runOut(build, []);
  for (let index = 0; index < duration - 1; index++) assert.equal(canonicalJson(empty[index]), canonicalJson(plain[index]), `tick ${index + 1}`);
  const { done, end_reason: endReason, ...rest } = empty[duration - 1];
  const { done: plainDone, end_reason: plainEnd, ...plainRest } = plain[duration - 1];
  assert.equal(canonicalJson(rest), canonicalJson(plainRest));
});

test("signal plans are extended over the run-out", () => {
  const cyclic = [{ signal_group_id: "g", tick: 0, until_tick: 3, state: "green", source: "s" },
    { signal_group_id: "g", tick: 3, until_tick: 5, state: "red", source: "s" }];
  // Cycle 5 from tick 0: ticks 5-7 green, 8-9 red, 10 green; the original rows stay as they were.
  assert.deepEqual(extendSignalPlan(cyclic, 5, 10), [...cyclic,
    { signal_group_id: "g", tick: 5, until_tick: 8, state: "green", source: "s" },
    { signal_group_id: "g", tick: 8, until_tick: 10, state: "red", source: "s" },
    { signal_group_id: "g", tick: 10, until_tick: 11, state: "green", source: "s" }]);
  // A one-shot timeline holds its last state up to the cap.
  assert.deepEqual(extendSignalPlan(cyclic, null, 10), [...cyclic,
    { signal_group_id: "g", tick: 5, until_tick: 11, state: "red", source: "s" }]);
});

test("structural_na metrics carry null", () => {
  const { episode } = run(IDS[0], 1);
  const metrics = byName(computeL0Metrics({ frames: episode.frames(), egoId: EGO, reference: episode.frames() }));
  for (const name of STRUCTURAL) {
    assert.equal(metrics[name].calibration, "structural_na", name);
    assert.equal(metrics[name].value, null, name);
  }
  for (const name of NAMES.filter(item => !STRUCTURAL.includes(item))) assert.equal(metrics[name].calibration, "under_validation");
});

test("stop_count on a synthetic speed trace", () => {
  assert.equal(countStops([0, 2, 0.2, 2, 0.1]), 2);
  // Below 1 m/s the ego never armed a stop; exactly 1 m/s does not exceed it, exactly 0.3 m/s does not fall below it.
  assert.equal(countStops([0, 0.9, 0.1, 1, 0.2]), 0);
  assert.equal(countStops([2, 0.3, 2, 0.29]), 1);
  assert.equal(countStops([]), 0);
});

test("clearance null when no two-wheelers", () => {
  const id = "unsignalized/all-way-stop";
  const { episode } = run(id, 1);
  const frames = episode.frames();
  assert.ok(frames.every(frame => frame.observation.agents.every(agent => !["motorcycle", "bicycle"].includes(agent.type))));
  const metrics = byName(computeL0Metrics({ frames, egoId: EGO, reference: frames }));
  assert.equal(metrics.min_lateral_clearance_two_wheeler_m.value, null);
});

test("lateral clearance between footprints whose longitudinal extents overlap", () => {
  const ego = { position_m: [0, 0, 0], yaw_rad: 0, length_m: 4, width_m: 2 };
  const beside = { position_m: [1, 2.5, 0], yaw_rad: 0, length_m: 2, width_m: 0.8 };
  assert.ok(Math.abs(lateralClearance(ego, beside) - 1.1) < 1e-12);
  // On the right, and with the ego turned by 90 degrees (forward is +y, left is -x).
  assert.ok(Math.abs(lateralClearance(ego, { ...beside, position_m: [-1, -1.6, 0] }) - 0.2) < 1e-12);
  const turned = { ...ego, yaw_rad: Math.PI / 2 };
  assert.ok(Math.abs(lateralClearance(turned, { ...beside, position_m: [-2.5, 1, 0], yaw_rad: Math.PI / 2 }) - 1.1) < 1e-12);
  // No longitudinal overlap: ahead by more than half of both lengths.
  assert.equal(lateralClearance(ego, { ...beside, position_m: [3.01, 2.5, 0] }), null);
  // A body on another level does not count (incident/bridge-staged: the ego on the ramp deck at z 8 m, motorcycles below).
  assert.equal(lateralClearance({ ...ego, height_m: 1.435, position_m: [0, 0, 8] }, beside), null);
  assert.ok(Math.abs(lateralClearance({ ...ego, height_m: 1.435, position_m: [0, 0, 0.5] }, beside) - 1.1) < 1e-12);
  // Overlapping footprints give a negative gap (interpenetration in the ego frame).
  assert.ok(lateralClearance(ego, { ...beside, position_m: [0, 1, 0] }) < 0);
});

test("a motorcycle filtering past the ego gives a finite clearance (straight-street, seed 1)", () => {
  // The motorcycles pass the ego at a lateral offset of -1.8 m (probed): |-1.8| - 0.7/2 - 1.78/2 = 0.56 m at the closest.
  const { episode } = run("arterial-filtering/straight-street", 1);
  const metrics = byName(computeL0Metrics({ frames: episode.frames(), egoId: EGO, reference: episode.frames() }));
  const clearance = metrics.min_lateral_clearance_two_wheeler_m.value;
  assert.ok(Number.isFinite(clearance) && clearance > 0 && clearance <= 0.56 + 1e-9, `clearance ${clearance}`);
});

test("lane-change requests count runs of consecutive ticks on one zone", () => {
  const deferred = (zone, reason = "outside_maneuver_window") => ({ zone_id: zone, status: "deferred", reason });
  const started = zone => ({ zone_id: zone, status: "started" });
  // Run 1: z1 deferred twice, then started. Run 2: z1 deferred, cut by a tick without a request. Run 3: z2 deferred, then z1.
  const ticks = [null, deferred("z1"), deferred("z1"), started("z1"), deferred("z1", "gap"), null, deferred("z2"), deferred("z1")];
  assert.deepEqual(countLaneChanges(ticks), { requested: 4, started: 1, deferred: 3,
    deferred_reasons: { gap: 1, outside_maneuver_window: 2 } });
  assert.deepEqual(countLaneChanges([]), { requested: 0, started: 0, deferred: 0, deferred_reasons: {} });
});

test("progress, travel time and speed agree with the episode on every template (seed 1)", () => {
  for (const id of IDS) {
    const { episode, steps } = run(id, 1);
    const frames = episode.frames();
    const metrics = byName(computeL0Metrics({ frames, egoId: EGO, reference: frames }));
    const progress = steps.reduce((sum, step) => sum + step.reward_terms.progress_m, 0);
    assert.ok(Math.abs(metrics.progress_m.value - progress) < 1e-6, `${id}: ${metrics.progress_m.value} vs ${progress}`);
    const dt = frames[0].observation.time_ns / frames[0].observation.tick / 1e9;
    if (steps.at(-1).end_reason === "goal_reached") {
      assert.ok(Math.abs(metrics.travel_time_s.value - steps.length * dt) < 1e-9, id);
    } else assert.equal(metrics.travel_time_s.value, null, id);
    assert.ok(Math.abs(metrics.mean_speed_mps.value - metrics.progress_m.value / (steps.length * dt)) < 1e-9, id);
    assert.equal(metrics.lane_change_requested.value, 0, id);
  }
});

test("lane-change counts read the applied outcome (freeway/exit-queued, seed 2)", () => {
  const { episode, steps } = run("freeway/exit-queued", 2, obs => {
    const zone = obs.route?.lane_change_options?.[0]?.zone_id;
    return zone ? { lane_change_zone_id: zone } : null;
  });
  const metrics = byName(computeL0Metrics({ frames: episode.frames(), egoId: EGO, reference: episode.frames() }));
  const applied = steps.map(step => step.applied.lane_change_request);
  assert.deepEqual([metrics.lane_change_requested.value, metrics.lane_change_started.value, metrics.lane_change_deferred.value],
    (({ requested, started, deferred }) => [requested, started, deferred])(countLaneChanges(applied)));
  assert.ok(metrics.lane_change_requested.value > 0);
  assert.equal(metrics.lane_change_requested.value, metrics.lane_change_started.value + metrics.lane_change_deferred.value);
});
