// G27 phase 1b Task 2: the research core's draw sites under the behaviour legacy flag (D11, Ruling R2, implicit rule 19, R20, R32).
// Every test sets the flag explicitly ({ legacy } or closed_loop.behaviour_legacy), so it passes with and without the
// JUNCTION_BEHAVIOUR_LEGACY switch. Expected "off" values are recomputed here with node:crypto over the canonical engine-stream
// text, outside the behaviour library.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { junctionRun } from "../parity/amit-run.mjs";
import { SYNTHETIC_RUN, syntheticPackage } from "../parity/test-support.mjs";
import { compileCorridorDriverProfiles } from "./corridor-driver-profiles.mjs";
import { compileLaneChanges } from "./corridor-lane-change.mjs";
import { QUEUE_START_SALT, compileQueueStartResponse } from "./corridor-queue-start.mjs";
import { compileRedEntryBehavior } from "./corridor-red-behavior.mjs";
import { createRedVehicleScenario } from "./corridor-red-vehicle-demo.mjs";
import { createStopComplianceScenario } from "./corridor-stop-compliance-demo.mjs";
import { SIGNAL_SETBACK_SALT, compileSignalSetback } from "./corridor-stop-setback.mjs";
import { compileStopCompliance } from "./corridor-stop-controls.mjs";
import { traitFraction } from "./corridor-trait-draw.mjs";
import { mobilVehicleAt } from "./corridor-lane-change.mjs";
import { comfortTraitAt } from "./corridor-comfort-trait.mjs";
import { CORRIDOR_VEHICLE_TYPES, CorridorWorld, comfortTraitDrawer, corridorVehicleBraking, loadCorridorScenario, preferredBrakingOf, reserveOccupancy, yieldApproachLimit }
  from "./corridor-world.mjs";

const PRE = { legacy: true };
const OFF = { legacy: false };

// The engine stream (library engine-streams.js) recomputed outside the library.
const engineDraw = (seed, purpose, subject, key = []) => {
  const digest = createHash("sha256").update(JSON.stringify(["g27-engine-streams-v1", seed, purpose, subject, key])).digest();
  return (Number(digest.readBigUInt64BE(0) >> 12n) + 0.5) / 2 ** 52;
};
const engineN = (...args) => engineDraw(...args) * 2 ** 52 - 0.5; // the 52-bit integer behind a draw

// The old expressions, copied verbatim from the draw sites at BASE 9520200.
const old = {
  trait: (seed, agentId, salt) => createHash("sha256").update(JSON.stringify([seed, agentId, salt])).digest().readUInt32LE() / 2 ** 32,
  profile: (seed, agentId, trait) =>
    createHash("sha256").update(JSON.stringify(["corridor-driver-profiles-v1", seed, agentId, trait])).digest().readUInt32BE(0) / (0xffff_ffff + 1),
  queueStartWord: (seed, id) => createHash("sha256").update(JSON.stringify([seed, id])).digest().readUInt32LE(),
  redWord: parts => createHash("sha256").update(JSON.stringify(parts)).digest().readUInt32LE(),
  stopCompliance: (seed, id) => createHash("sha256").update(JSON.stringify(["corridor-stop-compliance-v1", seed, id])).digest().readUInt32LE() / 2 ** 32,
  crossing: (seed, zoneId, agentId) => createHash("sha256").update(JSON.stringify([seed, zoneId, agentId])).digest().readUIntBE(0, 6) / 2 ** 48,
};

const IDS = Array.from({ length: 100 }, (_, i) => `car-${i}`);
const profiles = new Map([["car", { braking: 6 }], ["motorcycle", { braking: 7 }]]); // test fixture, not a model value

// Queue start, signal_head mode. With range [0, 1] s and dt = 2^-b the delay ceil(u / dt) recovers the draw: the 32-bit word
// for the legacy draw (b = 32), n + 1 for the 52-bit engine draw (b = 52).
function queueStartDelay(seed, id, bits, option) {
  const plan = compileQueueStartResponse({ mode: "signal_head", seed, distance_m: 20, by_type_s: { car: [0, 1] } }, profiles, 2 ** -bits,
    10, 1e-8, option);
  const agent = { id, type: "car", speed: 0, wait: "signal", position: 0, profile: { length: 4 },
    route: { transitions: [{ entry: 10, movementId: "m" }] } };
  const motion = { tick: 0, permits: new Map([["m", { groupId: "g" }]]), traffic: { signals: { g: { state: "green" } } } };
  return plan(agent, motion)?.delay ?? 0;
}

// Red entry: two red windows (ordinals 0 and 1), each after a green, group "g", movement "m". `ordinal` picks the window.
function redDecision(settings, id, option, ordinal = 0) {
  const decide = compileRedEntryBehavior(settings, profiles, [
    { signal_group_id: "g", state: "green", tick: 0, until_tick: 10 }, { signal_group_id: "g", state: "red", tick: 10, until_tick: 100 },
    { signal_group_id: "g", state: "green", tick: 100, until_tick: 110 }, { signal_group_id: "g", state: "red", tick: 110, until_tick: 200 },
  ], 1e-8, option);
  const start = [10, 110][ordinal];
  const agent = { id, type: "car", route: { transitions: [{ entry: 10, movementId: "m" }] } };
  const motion = { tick: start, dt: 0.1, permits: new Map([["m", { groupId: "g" }]]), traffic: { signals: { g: { state: "red", tick: start } } } };
  return decide(agent, 8, motion, () => false).state;
}
const redSettings = { seed: 3, min_red_s: 3, clear_s: 0.5, approach_m: 12 }; // test fixture, not a model value

function stopWilling(seed, id, probability, option) {
  const plan = compileStopCompliance({ seed, approach_m: 12, max_roll_speed_mps: 1.5, rolling_willingness_by_type: { car: probability } },
    profiles, option);
  const agent = { id, type: "car", speed: 5, route: { transitions: [{ entry: 10, movementId: "m" }] } };
  const permits = new Map([["m", { stopControl: { id: "stop-1", stopId: "line-1", minStopSeconds: 0 } }]]);
  return plan(agent, 5, { permits, traffic: { signals: {} }, dt: 0.1 }, 3, []).state.willing;
}

const setbackSpec = seed => ({ model: "empirical-quantile-v1", seed, by_type_m: { car: [0, 10] } }); // test fixture, not a model value

// The prohibited-marking scene of research/corridor-lane-change.test.mjs motorcycleScene: a rider catches a slower car in
// the aux lane, and its willingness to cross a solid marking (zone "dashed") is one Bernoulli draw. Returns the decision.
function crossingScenario(seed, probability, legacy) {
  const lane = (id, centerline_m, successors = []) => ({ id, centerline_m, successors, allowed_types: ["car", "motorcycle"] });
  const request = (id, station, speed, type) => ({ id, start_lane_id: "aux", end_lane_id: "out", entry_front_s_m: station, tick: 1, type,
    entry_speed_mps: speed, desired_mps: speed });
  const scenario = {
    manifest: { schema_version: "0.1", scenario_id: "g27-crossing", site_id: "synthetic", coordinate_frame: { axes: "ENU" },
      step_ns: 100_000_000, duration_ticks: 550, closed_loop: { model: "lane-following-v1", behaviour_legacy: legacy } },
    map: { topology_version: "connected-3d-v1", lanes: [
      lane("aux", [[0, 0, 0], [220, 0, 0], [260, 3.5, 0]], ["out"]),
      lane("main", [[-20, 3.5, 0], [260, 3.5, 0]], ["out"]),
      lane("out", [[260, 3.5, 0], [360, 3.5, 0]]),
    ], movements: [], signal_groups: [], stop_lines: [],
    merge_zones: [{ target_lane_id: "out", approach_lane_ids: ["aux", "main"], hold_distance_m: 45 }],
    lane_change_zones: [{ id: "dashed", source_lane_id: "aux", target_lane_id: "main", source_s_m: [20, 200], target_s_m: [40, 220],
      allowed_types: ["motorcycle"], trigger: "slower-leader", prohibited_crossing: { willingness_probability: probability, seed },
      source: "synthetic dashed marking" }] },
    arrivals: [request("rider", 32, 8, "motorcycle"), request("slower", 51, 5, "car")],
  };
  return scenario;
}
function crossingScene(transform, legacy) {
  return new CorridorWorld().reset(transform(crossingScenario(37, 0.5, legacy)));
}
function crossingDecision(seed, probability, legacy) {
  const world = new CorridorWorld();
  world.reset(crossingScenario(seed, probability, legacy));
  for (let frame = world.step(); !frame.done; frame = world.step()) {
    const decision = frame.events.find(event => event.type === "lane_marking_decision");
    if (decision) return decision.decision;
  }
  return null;
}

test("implicit rule 19 is gone: start delay and red willingness are independent at one seed", () => {
  // pre-g27: the start-delay draw and the red-willingness draw are one expression of (seed, agent id), so a driver slow to
  // start is exactly as likely to enter on red (隱含第 19 條). The site values show it.
  for (const id of IDS) {
    const word = old.queueStartWord(3, id);
    assert.equal(word, old.redWord([3, id]), id);
    assert.equal(queueStartDelay(3, id, 32, PRE), word, id);
    const willing = redDecision({ ...redSettings, willingness_by_type: { car: 0.5 } }, id, PRE).willing;
    assert.equal(willing, word / 2 ** 32 < 0.5, id);
  }
  // off: two purposes, two independent draws, different for every id.
  for (const id of IDS) {
    const start = engineDraw(3, "engine.corridor.queue_start_uniform", id);
    const red = engineDraw(3, "engine.corridor.red_entry_willing", id);
    assert.notEqual(start, red, id);
    assert.equal(queueStartDelay(3, id, 52, OFF), engineN(3, "engine.corridor.queue_start_uniform", id) + 1, id);
    const willing = redDecision({ ...redSettings, willingness_by_type: { car: 0.5 } }, id, OFF).willing;
    assert.equal(willing, red < 0.5, id);
  }
});

test("pre-g27 draw sites reproduce today's values bit for bit", () => {
  for (const id of IDS) {
    // corridor-trait-draw.mjs traitFraction, with both salts in use (the queue-start quantile and setback sites)
    for (const salt of [QUEUE_START_SALT, SIGNAL_SETBACK_SALT, "salt"]) assert.equal(traitFraction(5, id, salt, PRE), old.trait(5, id, salt));
    // corridor-driver-profiles.mjs sampleTrait
    const draw = compileCorridorDriverProfiles({ seed: 9, vehicle_types: { car: { standstill_gap_m: [1, 3] } } }, profiles, 0.1, PRE);
    assert.equal(draw(id, "car", { braking: 6, gap: 2 }).gap, 1 + 2 * old.profile(9, id, "standstill_gap_m"));
    // corridor-queue-start.mjs signal_head delay
    assert.equal(queueStartDelay(3, id, 32, PRE), old.queueStartWord(3, id));
    // corridor-red-behavior.mjs attempt clock and willingness
    const rate = redDecision({ ...redSettings, attempt_rate_per_s_by_type: { car: 0.6 } }, id, PRE);
    assert.equal(rate.attemptAfter, -Math.log1p(-((old.redWord([3, id, "g", "m", 0]) + 0.5) / 2 ** 32)) / 0.6);
    assert.equal(redDecision({ ...redSettings, willingness_by_type: { car: 0.3 } }, id, PRE).willing, old.redWord([3, id]) / 2 ** 32 < 0.3);
    // corridor-stop-controls.mjs compliance
    assert.equal(stopWilling(4, id, 0.4, PRE), old.stopCompliance(4, id) < 0.4);
    // corridor-stop-setback.mjs: linear interpolation at u·(n − 1) of [0, 10]
    assert.equal(compileSignalSetback(setbackSpec(6), profiles, undefined, PRE)({ id, type: "car" }), 10 * old.trait(6, id, SIGNAL_SETBACK_SALT));
  }
  // corridor-lane-change.mjs willingToCross, observed through the rider's lane_marking_decision
  for (const seed of [37, 1, 2, 3, 4, 5]) {
    const expected = old.crossing(seed, "dashed", "rider") < 0.5 ? "attempt_crossing" : "respect_marking";
    assert.equal(crossingDecision(seed, 0.5, "pre-g27"), expected, String(seed));
  }
});

test("a negative research seed runs in off and draws deterministically", () => {
  // R32: legacy validators accept any safe integer seed; the engine stream does too (but not -0).
  assert.equal(traitFraction(-7, "car-1", SIGNAL_SETBACK_SALT, OFF), engineDraw(-7, "engine.corridor.signal_stop_setback", "car-1"));
  assert.equal(compileSignalSetback(setbackSpec(-7), profiles, undefined, OFF)({ id: "car-1", type: "car" }),
    10 * engineDraw(-7, "engine.corridor.signal_stop_setback", "car-1"));
  assert.equal(stopWilling(-2, "car-1", 0.5, OFF), engineDraw(-2, "engine.corridor.stop_compliance", "car-1") < 0.5);
  const run = () => {
    const scenario = createRedVehicleScenario("compliant");
    Object.assign(scenario.manifest.closed_loop, { behaviour_legacy: "off",
      red_entry_behavior: { seed: -3, min_red_s: 3, clear_s: 0.5, approach_m: 12, attempt_rate_per_s_by_type: { motorcycle: 0.6 } } });
    const world = new CorridorWorld();
    const frames = [world.reset(scenario)];
    do frames.push(world.step()); while (!frames.at(-1).done);
    return frames;
  };
  const first = run();
  assert.ok(first.length > 1);
  assert.deepEqual(run(), first);
});

test("off draw sites use engineUniform with the registered purpose", () => {
  const id = "car-7";
  assert.equal(traitFraction(5, id, QUEUE_START_SALT, OFF), engineDraw(5, "engine.corridor.queue_start_quantile", id));
  assert.equal(traitFraction(5, id, SIGNAL_SETBACK_SALT, OFF), engineDraw(5, "engine.corridor.signal_stop_setback", id));
  assert.throws(() => traitFraction(5, id, "salt", OFF), /salt/); // off has an engine purpose for the two salts in use only
  const draw = compileCorridorDriverProfiles({ seed: 9, vehicle_types: { car: { standstill_gap_m: [1, 3] } } }, profiles, 0.1, OFF);
  assert.equal(draw(id, "car", { braking: 6, gap: 2 }).gap, 1 + 2 * engineDraw(9, "engine.corridor.driver_profile", id, ["standstill_gap_m"]));
  assert.equal(queueStartDelay(3, id, 52, OFF), engineN(3, "engine.corridor.queue_start_uniform", id) + 1);
  const rate = redDecision({ ...redSettings, attempt_rate_per_s_by_type: { car: 0.6 } }, id, OFF);
  assert.equal(rate.attemptAfter, -Math.log1p(-engineDraw(3, "engine.corridor.red_entry_attempt", id, ["g", "m", 0])) / 0.6);
  // The attempt clock is drawn per red window: the second window (ordinal 1) has its own draw (review M1).
  const second = redDecision({ ...redSettings, attempt_rate_per_s_by_type: { car: 0.6 } }, id, OFF, 1);
  assert.equal(second.attemptAfter, -Math.log1p(-engineDraw(3, "engine.corridor.red_entry_attempt", id, ["g", "m", 1])) / 0.6);
  assert.notEqual(second.attemptAfter, rate.attemptAfter);
  assert.equal(redDecision({ ...redSettings, willingness_by_type: { car: 0.3 } }, id, OFF).willing,
    engineDraw(3, "engine.corridor.red_entry_willing", id) < 0.3);
  assert.equal(stopWilling(4, id, 0.4, OFF), engineDraw(4, "engine.corridor.stop_compliance", id) < 0.4);
  assert.equal(compileSignalSetback(setbackSpec(6), profiles, undefined, OFF)({ id, type: "car" }),
    10 * engineDraw(6, "engine.corridor.signal_stop_setback", id));
  for (const seed of [37, 1, 2, 3, 4, 5]) {
    const expected = engineDraw(seed, "engine.corridor.no_crossing_line", "rider", ["dashed"]) < 0.5 ? "attempt_crossing" : "respect_marking";
    assert.equal(crossingDecision(seed, 0.5, "off"), expected, String(seed));
  }
});

// Frames hash as parity/amit-run.mjs junctionRun computes it, for a world built directly.
function directFramesSha256(scenario) {
  const world = new CorridorWorld({ useEnvLegacy: false });
  const hash = createHash("sha256");
  let frame = world.reset(scenario);
  hash.update(JSON.stringify(frame));
  do {
    frame = world.step();
    hash.update(JSON.stringify(frame));
  } while (!frame.done);
  return hash.digest("hex");
}

test("junctionRun pins pre-g27 whatever the package says", async () => {
  const dir = await mkdtemp(join(tmpdir(), "junction-g27-"));
  try {
    // A synthetic package with two seeded draws that move frames: a per-vehicle signal stop setback (S2 quantile table)
    // and the G15 E3 R2 start response, lognormal-position-v1 with a five-quantile table, so the drawn quantile index
    // (floor(u·5)) is visible. Its red is lengthened to 6 s so the lead queues at the line before green.
    // The package manifest says "off"; junctionRun must still run "pre-g27" (R20). The compiled scenario's legacy is
    // observed through the frames: junctionRun's frames hash equals a world built directly with "pre-g27" and differs
    // from one built with "off"; the direct worlds' queue_start_position delays show each flag's quantile draw.
    const request = (id, tick, speed) => ({ id, type: "car", tick, start_lane_id: "approach", end_lane_id: "departure", desired_mps: 13,
      entry_speed_mps: speed });
    const manifestPath = await syntheticPackage(dir, { arrivals: [request("lead", 1, 6), request("follow", 4, 6)] });
    await writeFile(join(manifestPath, "..", "signals.json"), JSON.stringify([
      { signal_group_id: "AT", tick: 0, until_tick: 60, state: "red", source: "fixture" },
      { signal_group_id: "AT", tick: 60, until_tick: 121, state: "green", source: "fixture" }]));
    // test fixtures, not model values
    const setback = { model: "empirical-quantile-v1", seed: 11, by_type_m: { car: [0, 2, 4, 6, 8] } };
    const table = [0.2, 0.5, 0.9, 1.4, 2.0];
    const queueStart = { mode: "lognormal-position-v1", seed: 3, distance_m: 40,
      trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: 0.1, jitter_m: 0.25 },
      cells: Object.fromEntries(["1", "2-4", "5+"].map(group => [`car:${group}`, { quantiles_s: table }])) };
    const manifest = JSON.parse(await readFile(manifestPath, "utf8"));
    Object.assign(manifest.closed_loop, { behaviour_legacy: "off", signal_stop_setback_m: setback, queue_start_response: queueStart });
    await writeFile(manifestPath, JSON.stringify(manifest));
    const run = await junctionRun(manifestPath, SYNTHETIC_RUN);
    const direct = async legacy => {
      const scenario = await loadCorridorScenario(manifestPath, { useEnvLegacy: false });
      Object.assign(scenario.manifest.closed_loop, SYNTHETIC_RUN.closedLoop, { behaviour_legacy: legacy });
      const sha = directFramesSha256(scenario);
      const world = new CorridorWorld({ useEnvLegacy: false });
      world.reset(scenario);
      const positions = [];
      for (let frame = world.step(); ; frame = world.step()) {
        positions.push(...frame.events.filter(event => event.type === "queue_start_position"));
        if (frame.done) break;
      }
      return { sha, positions };
    };
    const pre = await direct("pre-g27");
    const off = await direct("off");
    for (const [{ positions }, u] of [[pre, id => old.trait(3, id, QUEUE_START_SALT)],
      [off, id => engineDraw(3, "engine.corridor.queue_start_quantile", id)]]) {
      assert.ok(positions.length > 0, "the lead is a start-response candidate");
      for (const event of positions) assert.equal(event.delay_s, table[Math.floor(u(event.agent_id) * table.length)], event.agent_id);
    }
    assert.notDeepEqual(pre.positions.map(event => event.delay_s), off.positions.map(event => event.delay_s));
    assert.notEqual(pre.sha, off.sha, "the fixture must tell the two flag states apart");
    assert.equal(run.frames_sha256, pre.sha);
    assert.ok(run.start_releases?.green >= 1, JSON.stringify(run.start_releases)); // junctionRun ran the lognormal start response
    // A closedLoop override cannot unpin it either.
    const overridden = await junctionRun(manifestPath, { ...SYNTHETIC_RUN, closedLoop: { ...SYNTHETIC_RUN.closedLoop, behaviour_legacy: "off" } });
    assert.equal(overridden.frames_sha256, pre.sha);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// ---- Fix round 1 (review I2, Ruling P1b-T2e): the flag is required inside, and every site follows the manifest key. ----

test("internal draw functions require an explicit legacy boolean", () => {
  // Only the entry points (the CorridorWorld option and the manifest key) resolve the switch; a dropped or mistyped flag
  // inside throws instead of silently reading JUNCTION_BEHAVIOUR_LEGACY.
  const map = { lanes: [], movements: [], stop_lines: [] };
  const calls = {
    traitFraction: option => traitFraction(5, "car-1", SIGNAL_SETBACK_SALT, option),
    driverProfiles: option => compileCorridorDriverProfiles({ seed: 9, vehicle_types: {} }, profiles, 0.1, option),
    queueStart: option => compileQueueStartResponse({ mode: "signal_head", seed: 3, distance_m: 20, by_type_s: { car: [0, 1] } }, profiles,
      0.1, 10, 1e-8, option),
    redEntry: option => compileRedEntryBehavior({ ...redSettings, willingness_by_type: { car: 0.5 } }, profiles, [], 1e-8, option),
    stopCompliance: option => compileStopCompliance({ seed: 4, approach_m: 12, max_roll_speed_mps: 1.5,
      rolling_willingness_by_type: { car: 0.4 } }, profiles, option),
    laneChanges: option => compileLaneChanges(map, () => null, null, new Map(), option),
    setback: option => compileSignalSetback(setbackSpec(6), profiles, undefined, option),
  };
  for (const [name, call] of Object.entries(calls)) {
    for (const option of [undefined, {}, { legacy: "off" }, { legacy: "pre-g27" }, { legacy: 1 }, { legacy: null }]) {
      assert.throws(() => call(option), /legacy must be a boolean/, `${name} ${JSON.stringify(option)}`);
    }
    for (const option of [PRE, OFF]) call(option);
  }
  // Absent settings still need the flag, so a dropped argument fails in every scenario, not only in the ones that draw.
  assert.throws(() => compileQueueStartResponse(undefined, profiles, 0.1, 10, 1e-8), /legacy must be a boolean/);
  assert.throws(() => compileSignalSetback(undefined, profiles), /legacy must be a boolean/);
});

// One signalised approach (the scene of corridor-g15-start-response.test.mjs startScene): 100 m to the stop line at x = 0,
// red to tick 300, then green; four cars arrive 1.5 s apart and queue at the red. step_ns 100_100_100 lets the
// lognormal trigger sample every tick.
const SIGNAL_STEP_S = 100_100_100 / 1e9;
function signalScene(closedLoop, behaviourLegacy) {
  const map = { topology_version: "connected-3d-v1", coordinate_frame: { axes: "ENU", origin: null, registration: "unregistered_local" },
    lanes: [
      { id: "in", centerline_m: [[-100, 0, 0], [0, 0, 0]], successors: ["out"], allowed_types: ["car"] },
      { id: "out", centerline_m: [[20, 0, 0], [120, 0, 0]], successors: [], allowed_types: ["car"] }],
    movements: [{ id: "through", incoming_lane_id: "in", outgoing_lane_id: "out", path_m: [[0, 0, 0], [20, 0, 0]] }],
    stop_lines: [{ id: "stopline:in", line_m: [[0, -2, 0], [0, 2, 0]], lane_id: "in" }],
    signal_groups: [{ id: "T", movement_ids: ["through"], stop_line_ids: ["stopline:in"] }] };
  const arrivals = Array.from({ length: 4 }, (_, i) => ({ id: `v${i + 1}`, type: "car", tick: 1 + 15 * i, start_lane_id: "in",
    end_lane_id: "out", desired_mps: 13, entry_front_s_m: 5, entry_speed_mps: 8 }));
  const manifest = { schema_version: "0.1", scenario_id: "g27-signal", site_id: "synthetic", coordinate_frame: map.coordinate_frame,
    step_ns: 100_100_100, duration_ticks: 600,
    closed_loop: { model: "lane-following-v1", following: "leader-braking-v1", behaviour_legacy: behaviourLegacy, ...closedLoop } };
  const signalIntervals = [{ signal_group_id: "T", tick: 0, until_tick: 300, state: "red", source: "fixture" },
    { signal_group_id: "T", tick: 300, until_tick: 601, state: "green", source: "fixture" }];
  return { manifest, map, arrivals, signalIntervals };
}
function runWorld(scenario) {
  const world = new CorridorWorld();
  const frames = [world.reset(scenario)];
  do frames.push(world.step()); while (!frames.at(-1).done);
  return { frames, events: frames.flatMap(frame => frame.events ?? []) };
}
const FLAGS = [["pre-g27", true], ["off", false]];

test("world: driver_profile follows closed_loop.behaviour_legacy", () => {
  const driver_profiles = { seed: 12, vehicle_types: { car: { standstill_gap_m: [1, 3] } } }; // test fixture, not a model value
  const gaps = {};
  for (const [flag, legacy] of FLAGS) {
    const { frames } = runWorld(signalScene({ driver_profiles }, flag));
    const seen = new Map(frames.flatMap(frame => (frame.observation ?? frame).agents.map(agent => [agent.id, agent.driver_profile])));
    assert.equal(seen.size, 4);
    for (const [id, profile] of seen) {
      const u = legacy ? old.profile(12, id, "standstill_gap_m") : engineDraw(12, "engine.corridor.driver_profile", id, ["standstill_gap_m"]);
      assert.equal(profile.standstill_gap_m, 1 + 2 * u, `${flag} ${id}`);
    }
    gaps[flag] = [...seen.values()].map(profile => profile.standstill_gap_m);
  }
  assert.notDeepEqual(gaps["pre-g27"], gaps.off);
});

test("world: queue_start_uniform follows closed_loop.behaviour_legacy", () => {
  const response = { mode: "signal_head", seed: 7, distance_m: 50, by_type_s: { car: [0.5, 2.0] } }; // test fixture, not a model value
  const delays = {};
  for (const [flag, legacy] of FLAGS) {
    const waits = runWorld(signalScene({ queue_start_response: response }, flag)).events.filter(event => event.type === "queue_start_wait");
    assert.ok(waits.length > 0);
    for (const event of waits) {
      const u = legacy ? old.queueStartWord(7, event.agent_id) / 2 ** 32 : engineDraw(7, "engine.corridor.queue_start_uniform", event.agent_id);
      assert.equal(event.delay_ticks, Math.ceil((0.5 + u * 1.5) / SIGNAL_STEP_S), `${flag} ${event.agent_id}`);
    }
    delays[flag] = waits.map(event => event.delay_ticks);
  }
  assert.notDeepEqual(delays["pre-g27"], delays.off);
});

test("world: queue_start_quantile follows closed_loop.behaviour_legacy", () => {
  const table = [0.2, 0.5, 0.9, 1.4, 2.0]; // test fixture, not a model value
  const response = { mode: "lognormal-position-v1", seed: 3, distance_m: 40,
    trigger: { rule: "confirmed-onset-v1", min_step_m: 0.02, min_intervals: 3, interval_s: SIGNAL_STEP_S, jitter_m: 0.25 },
    cells: Object.fromEntries(["1", "2-4", "5+"].map(group => [`car:${group}`, { quantiles_s: table }])) };
  const delays = {};
  for (const [flag, legacy] of FLAGS) {
    const positions = runWorld(signalScene({ queue_start_response: response }, flag)).events
      .filter(event => event.type === "queue_start_position");
    assert.ok(positions.length >= 2);
    for (const event of positions) {
      const u = legacy ? old.trait(3, event.agent_id, QUEUE_START_SALT) : engineDraw(3, "engine.corridor.queue_start_quantile", event.agent_id);
      assert.equal(event.delay_s, table[Math.floor(u * table.length)], `${flag} ${event.agent_id}`);
    }
    delays[flag] = positions.map(event => event.delay_s);
  }
  assert.notDeepEqual(delays["pre-g27"], delays.off);
});

test("world: signal_stop_setback follows closed_loop.behaviour_legacy", () => {
  const sample = [0.5, 1.5, 4]; // test fixture, not a model value
  const spec = { model: "empirical-quantile-v1", seed: 7, by_type_m: { car: sample } };
  const stops = {};
  for (const [flag, legacy] of FLAGS) {
    const { frames } = runWorld(signalScene({ signal_stop_setback_m: spec }, flag));
    const lead = frames.find(frame => frame.observation?.tick === 299).observation.agents.find(agent => agent.id === "v1");
    const u = legacy ? old.trait(7, "v1", SIGNAL_SETBACK_SALT) : engineDraw(7, "engine.corridor.signal_stop_setback", "v1");
    const at = u * (sample.length - 1);
    const i = Math.floor(at);
    const setback = sample[i] + (at - i) * (sample[i + 1] - sample[i]);
    assert.ok(Math.abs(lead.position_m[0] + lead.length_m / 2 + setback) < 1e-8, `${flag}: the lead stops ${setback} m before the line`);
    stops[flag] = lead.position_m[0];
  }
  assert.notEqual(stops["pre-g27"], stops.off);
});

function redRun(behaviour, flag) {
  const scenario = createRedVehicleScenario("compliant");
  Object.assign(scenario.manifest.closed_loop, { behaviour_legacy: flag, red_entry_behavior: behaviour });
  return runWorld(scenario).events.filter(event => event.type === "vehicle_signal_violation");
}

test("world: red_entry_willing follows closed_loop.behaviour_legacy", () => {
  // The demo's motorcycle meets one red (major-signal, movement west-to-east); with willingness 1 it enters once
  // (corridor-red-behavior.test.mjs), so at 0.5 it enters exactly when its willingness draw is below 0.5.
  const outcomes = {};
  for (const [flag, legacy] of FLAGS) {
    outcomes[flag] = [];
    for (let seed = 1; seed <= 8; seed++) {
      const u = legacy ? old.redWord([seed, "motorcycle"]) / 2 ** 32 : engineDraw(seed, "engine.corridor.red_entry_willing", "motorcycle");
      const entered = redRun({ seed, min_red_s: 3, clear_s: 0.5, approach_m: 12, willingness_by_type: { motorcycle: 0.5 } }, flag).length === 1;
      assert.equal(entered, u < 0.5, `${flag} seed ${seed}`);
      outcomes[flag].push(entered);
    }
  }
  assert.notDeepEqual(outcomes["pre-g27"], outcomes.off);
});

test("world: red_entry_attempt follows closed_loop.behaviour_legacy", () => {
  // Seeds 2 and 7 draw an attempt time past the side traffic's clearance under both flags (test fixtures), so the violation
  // follows the attempt clock by one fixed lag: tick − ceil(attemptAfter / dt) is the same in all four runs.
  const lags = new Set();
  const ticks = {};
  for (const [flag, legacy] of FLAGS) {
    ticks[flag] = [];
    for (const seed of [2, 7]) {
      const u = legacy ? (old.redWord([seed, "motorcycle", "major-signal", "west-to-east", 0]) + 0.5) / 2 ** 32
        : engineDraw(seed, "engine.corridor.red_entry_attempt", "motorcycle", ["major-signal", "west-to-east", 0]);
      const attemptAfter = -Math.log1p(-u) / 0.6;
      const [violation] = redRun({ seed, min_red_s: 3, clear_s: 0.5, approach_m: 12, attempt_rate_per_s_by_type: { motorcycle: 0.6 } }, flag);
      lags.add(violation.tick - Math.ceil(attemptAfter / 0.1));
      ticks[flag].push(violation.tick);
    }
  }
  assert.equal(lags.size, 1, JSON.stringify(ticks));
  assert.notDeepEqual(ticks["pre-g27"], ticks.off);
});

test("world: stop_compliance follows closed_loop.behaviour_legacy", () => {
  const decisions = {};
  for (const [flag, legacy] of FLAGS) {
    const scenario = createStopComplianceScenario("signed-mixed");
    scenario.manifest.closed_loop.behaviour_legacy = flag;
    const { seed, rolling_willingness_by_type: byType } = scenario.manifest.closed_loop.stop_compliance;
    const rows = runWorld(scenario).events.filter(event => event.type === "stop_sign_compliance_decision");
    assert.equal(rows.length, 12);
    for (const event of rows) {
      const u = legacy ? old.stopCompliance(seed, event.agent_id) : engineDraw(seed, "engine.corridor.stop_compliance", event.agent_id);
      assert.equal(event.decision, u < byType[event.agent_type] ? "rolling_stop" : "full_stop", `${flag} ${event.agent_id}`);
    }
    decisions[flag] = rows.map(event => event.decision);
  }
  assert.notDeepEqual(decisions["pre-g27"], decisions.off);
});

test("world: no_crossing_line follows closed_loop.behaviour_legacy", () => {
  const decisions = {};
  for (const [flag, legacy] of FLAGS) {
    decisions[flag] = [37, 1, 2, 3, 4, 5].map(seed => {
      const u = legacy ? old.crossing(seed, "dashed", "rider") : engineDraw(seed, "engine.corridor.no_crossing_line", "rider", ["dashed"]);
      const decision = crossingDecision(seed, 0.5, flag);
      assert.equal(decision, u < 0.5 ? "attempt_crossing" : "respect_marking", `${flag} seed ${seed}`);
      return decision;
    });
  }
  assert.notDeepEqual(decisions["pre-g27"], decisions.off);
});

test("a -0 crossing seed fails at reset in off, not at the first decision (review M5)", () => {
  // R32: an engine stream takes any safe integer seed but -0; "off" builds the crossing streams when it compiles.
  const scenario = scene => { const zone = scene.map.lane_change_zones[0]; zone.prohibited_crossing.seed = -0; return scene; };
  assert.throws(() => crossingScene(scenario, "off"), /seed/);
  assert.doesNotThrow(() => crossingScene(scenario, "pre-g27"));
});

test("a misspelt behaviour legacy key is rejected (review M6)", () => {
  for (const key of ["behavior_legacy", "behaviourLegacy", "behaviorLegacy"]) {
    const scenario = signalScene({}, "off");
    delete scenario.manifest.closed_loop.behaviour_legacy;
    scenario.manifest.closed_loop[key] = "pre-g27";
    assert.throws(() => new CorridorWorld().reset(scenario), /closed_loop\.behaviour_legacy/, key);
  }
});

test("a -0 seed throws in off even after seed 0 cached its stream (review N2)", () => {
  // The traitFraction stream cache must not let -0 reuse seed 0's stream: call 0 first, then -0, in this one process.
  assert.equal(typeof traitFraction(0, "car-1", QUEUE_START_SALT, OFF), "number");
  assert.throws(() => traitFraction(-0, "car-1", QUEUE_START_SALT, OFF), /seed must be a safe integer and not -0/);
  assert.throws(() => traitFraction(-0, "car-2", SIGNAL_SETBACK_SALT, OFF), /seed must be a safe integer and not -0/);
});

// ---- G27 1b Task 4 (D14, D15, R30): the comfort trait lives on the agent in "off" and nowhere in "pre-g27". ----

test("preferredBraking is bit-identical with and without profiles: the v0 draw is the class capability, bit for bit, for all 6 classes", () => {
  // The real path: the v0 comfort draw (comfortTraitDrawer, the function prepareRequest's comfortFor calls) against the class
  // capability (corridorVehicleBraking), not a value computed here. Then min(braking*grip, trait*grip) is the old expression.
  const drawComfort = comfortTraitDrawer();
  const classes = CORRIDOR_VEHICLE_TYPES; // the engine's real class ids (car, motorcycle, bicycle, bus, heavy_vehicle, articulated_vehicle)
  assert.equal(classes.length, 6);
  for (const type of classes) {
    assert.ok(Object.is(drawComfort(type, `${type}-1`), corridorVehicleBraking(type)), `${type}: draw is bit-identical to the capability`);
    assert.ok(Object.is(drawComfort(type, `${type}-2`), corridorVehicleBraking(type)), `${type}: independent of the subject`);
  }
  for (const type of classes) for (const grip of [1, 0.72, 0.3]) {
    const profile = { braking: corridorVehicleBraking(type) }; // the capability, as in a profile without driver_profiles
    const braking = profile.braking * grip;
    const trait = drawComfort(type, `${type}-1`);
    assert.ok(Object.is(preferredBrakingOf(profile, trait, braking, grip), braking), `off ${type} grip ${grip}`);
    assert.ok(Object.is(preferredBrakingOf(profile, undefined, braking, grip), braking), `pre-g27 ${type} grip ${grip}`);
  }
  // A driver profile's own comfort stays the old min verbatim.
  const profile = { braking: 3.5, driverComfortBrakingMps2: 2.2 };
  for (const grip of [1, 0.72, 0.3]) {
    const braking = profile.braking * grip, old = Math.min(braking, profile.driverComfortBrakingMps2 * grip);
    assert.ok(Object.is(preferredBrakingOf(profile, profile.driverComfortBrakingMps2, braking, grip), old));
    assert.ok(Object.is(preferredBrakingOf(profile, undefined, braking, grip), old));
  }
});

test("D15 sites read the trait in off and min(2, braking) in pre-g27", () => {
  const profile = { length: 4.5, width: 1.85, braking: 4, gap: 1.7, acceleration: 2.4 }; // test fixture, not a model value
  const withTrait = { id: "a", type: "car", speed: 10, cruise: 13, profile, comfortDecelMps2: 3 }; // trait != 2 and != braking
  const without = { ...withTrait }; delete without.comfortDecelMps2;
  // site 1: the follower record packed into a leader's occupancy interval
  const interval = (agent, legacy = false) => {
    const occupied = new Map();
    reserveOccupancy(occupied, true, agent, { id: "seg" }, 0, 5, 0, undefined, undefined, undefined, legacy);
    return [...occupied.values()][0][0].comfort_braking_mps2;
  };
  assert.equal(interval(withTrait), 3);
  assert.equal(interval(without, true), 2);
  assert.equal(interval({ ...without, profile: { ...profile, driverComfortBrakingMps2: 1.4 } }, true), 1.4);
  assert.throws(() => interval(without), /D15: agent a has no comfortDecelMps2 at follower record/);
  // site 2: C-23 yield approach speed. The caller passes preferredBraking (already min(capability, comfort*grip)).
  const motion = { legacy: false, hasYieldApproachLimit: true, dt: 0.1, permits: new Map([["m", { yieldRule: { approachSpeed: 3 } }]]),
    traffic: { signals: {} } };
  const route = { transitions: [{ entry: 60, movementId: "m" }] };
  const approach = (agent, braking) => {
    const step = braking * motion.dt, distance = 60 - 10;
    return Math.sqrt(step ** 2 + 3 ** 2 + 2 * braking * distance) - step;
  };
  const speedLimit = (agent, preferred, legacy = false) => yieldApproachLimit({ ...agent, route }, 10, { ...motion, legacy }, preferred, 4);
  assert.equal(speedLimit(withTrait, 3), Math.max(10 - 4 * 0.1, approach(withTrait, 3)));
  assert.equal(speedLimit(without, 4, true), Math.max(10 - 4 * 0.1, approach(without, 2)));
  assert.throws(() => speedLimit(without, 4), /D15: agent a has no comfortDecelMps2 at C-23/);
  // site 3: C-38 MOBIL vehicle record
  assert.equal(mobilVehicleAt(withTrait, 20, 1, false).comfort_braking_mps2, 3);
  assert.equal(mobilVehicleAt(without, 20, 1, true).comfort_braking_mps2, 2);
  assert.throws(() => mobilVehicleAt(without, 20, 1, false), /D15: agent a has no comfortDecelMps2 at C-38/);
  // the shared resolver every other site (C-02 planner x3, filtering clearance, path-conflict comfort) goes through
  assert.equal(comfortTraitAt(withTrait, false, "x"), 3);
  assert.equal(comfortTraitAt(without, true, "x"), undefined);
  assert.throws(() => comfortTraitAt(without, false, "the site"), /at the site/);
  assert.throws(() => comfortTraitAt({ ...without, comfortDecelMps2: NaN }, false, "the site"), /at the site/);
});

// A flow-migration scene (research/corridor-exact-checkpoint.test.mjs) with a car on each approach.
function flowScene(legacy, closedLoop = {}) {
  const lane = (id, centerline_m, successors = [], allowed_types = ["car", "motorcycle"]) => ({ id, centerline_m, successors, allowed_types });
  return { manifest: { schema_version: "0.1", scenario_id: "g27-trait", site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 250,
    closed_loop: { model: "lane-following-v1", external_flow: true, behaviour_legacy: legacy, ...closedLoop } },
  map: { topology_version: "connected-3d-v1", lanes: [lane("main", [[0, 0, 0], [60, 0, 0]], ["out"]), lane("out", [[60, 0, 0], [200, 0, 0]])],
    movements: [], stop_lines: [], signal_groups: [] }, arrivals: [] };
}
const flowCar = (id, type = "car") => ({ id, type, start_lane_id: "main", end_lane_id: "out", desired_mps: 12 });

test("in off every admitted agent carries comfortDecelMps2 = the capability; pre-g27 adds nothing", () => {
  for (const [flag, legacy] of FLAGS) {
    const world = new CorridorWorld({ useEnvLegacy: false });
    world.reset(flowScene(flag));
    world.step({ arrivals: [flowCar("c1")], receiving_slots: 2 });
    for (let i = 0; i < 20; i++) world.step({ receiving_slots: 2 });
    world.step({ arrivals: [flowCar("m1", "motorcycle")], receiving_slots: 2 });
    for (let i = 0; i < 4; i++) world.step({ receiving_slots: 2 });
    const traits = world.driverComfortTraits();
    assert.deepEqual([...traits.keys()].sort(), ["c1", "m1"], flag);
    assert.equal(traits.get("c1"), legacy ? undefined : corridorVehicleBraking("car"), flag);
    assert.equal(traits.get("m1"), legacy ? undefined : corridorVehicleBraking("motorcycle"), flag);
  }
});

test("a driver profile's comfort is the trait in off (shared profile untouched, no driver_profile key without driver_profiles)", () => {
  const driver_profiles = { seed: 5, vehicle_types: { car: { comfortable_braking_mps2: [1.5, 2.5] } } }; // test fixture, not a model value
  const world = new CorridorWorld({ useEnvLegacy: false });
  world.reset(flowScene("off", { driver_profiles }));
  world.step({ arrivals: [flowCar("c1")], receiving_slots: 2 });
  const trait = world.driverComfortTraits().get("c1");
  assert.equal(trait, 1.5 + (2.5 - 1.5) * engineDraw(5, "engine.corridor.driver_profile", "c1", ["comfortable_braking_mps2"]));
  assert.ok(trait < corridorVehicleBraking("car"));
});

test("after a restore in off, comfortDecelMps2 equals the pre-restore value", () => {
  for (const driver_profiles of [undefined, { seed: 5, vehicle_types: { car: { comfortable_braking_mps2: [1.5, 2.5] } } }]) {
    const closedLoop = driver_profiles === undefined ? {} : { driver_profiles };
    const world = new CorridorWorld({ useEnvLegacy: false });
    world.reset(flowScene("off", closedLoop));
    world.step({ arrivals: [flowCar("c1")], receiving_slots: 2 });
    for (let i = 0; i < 20; i++) world.step({ receiving_slots: 2 });
    world.step({ arrivals: [flowCar("m1", "motorcycle")], receiving_slots: 2 });
    for (let i = 0; i < 4; i++) world.step({ receiving_slots: 2 });
    const before = world.driverComfortTraits();
    assert.equal(before.size, 2);
    const checkpoint = JSON.parse(JSON.stringify(world.checkpointExactFlow()));
    assert.ok(!JSON.stringify(checkpoint).includes("comfort"), "the checkpoint carries no trait");
    const exact = new CorridorWorld({ useEnvLegacy: false });
    exact.restoreExactFlow(flowScene("off", closedLoop), checkpoint);
    assert.deepEqual(exact.driverComfortTraits(), before);
    const flow = new CorridorWorld({ useEnvLegacy: false });
    const rows = checkpoint.active.map(row => ({ ...row, lane_id: "main", s_m: row.position, speed_mps: row.speed_mps }));
    flow.restoreFlow(flowScene("off", closedLoop), { tick: checkpoint.tick, start_lane_id: "main", end_lane_id: "out", pending: [], active: rows });
    assert.deepEqual(flow.driverComfortTraits(), before);
  }
});

test("pre-g27 observation without driver_profiles has no driver_profile key and its frame hash equals BASE", async () => {
  const dir = await mkdtemp(join(tmpdir(), "junction-g27-"));
  try {
    const manifestPath = await syntheticPackage(dir);
    const base = JSON.parse(readFileSync(new URL("../docs/superpowers/research/2026-11-26-g27-p1b-results/base-hashes.json", import.meta.url), "utf8"));
    const frames = {};
    for (const flag of ["pre-g27", "off"]) {
      const scenario = await loadCorridorScenario(manifestPath, { useEnvLegacy: false });
      Object.assign(scenario.manifest.closed_loop, SYNTHETIC_RUN.closedLoop, { behaviour_legacy: flag });
      const world = new CorridorWorld({ useEnvLegacy: false });
      const hash = createHash("sha256");
      let frame = world.reset(scenario);
      const seen = [];
      hash.update(JSON.stringify(frame));
      do { seen.push(frame); frame = world.step(); hash.update(JSON.stringify(frame)); } while (!frame.done);
      seen.push(frame);
      frames[flag] = hash.digest("hex");
      const text = JSON.stringify(seen);
      assert.ok(!text.includes("driver_profile") && !text.includes("comfortDecel") && !text.includes("comfort_decel"), `${flag}: the trait is never observed`);
    }
    assert.equal(frames["pre-g27"], base.g15_e1_style.frames_sha256.js);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

// A parking scene: one initially parked car and two arrivals that park, then depart (admission, parking departure, initial parked).
function parkingScene(flag) {
  const lane = (id, from, to, successors = []) => ({ id, centerline_m: [from, to], successors, allowed_types: ["car", "motorcycle"] });
  return { manifest: { schema_version: "0.1", scenario_id: "g27-trait-parking", site_id: "test", coordinate_frame: { axes: "ENU" },
    step_ns: 100_000_000, duration_ticks: 650, closed_loop: { model: "lane-following-v1", behaviour_legacy: flag } },
  map: { topology_version: "connected-3d-v1",
    lanes: [lane("in", [0, 0, 0], [30, 0, 0]), lane("out", [30, 4, 0], [45, 4, 0], ["street"]), lane("street", [45, 4, 0], [120, 4, 0])],
    movements: [], stop_lines: [], signal_groups: [] },
  arrivals: ["a", "b"].map(id => ({ id, type: "car", tick: 1, start_lane_id: "in", end_lane_id: "in", desired_mps: 6,
    parking: { facility_id: "lot", dwell_ticks: 20, release_tick: 200, exit_end_lane_id: "street" } })),
  parking: { facilities: [{ id: "lot", entry_lane_id: "in", exit_lane_id: "out", capacity: 1, entry_gates: 1, entry_service_ticks: 15,
    exit_gates: 1, exit_service_ticks: 10 }],
  initial_parked: [{ id: "initial", type: "car", facility_id: "lot", release_tick: 90, exit_end_lane_id: "street", desired_mps: 6 }] },
  closures: [{ lane_id: "out", tick: 0, until_tick: 180 }] };
}

test("in off every admission path yields agents carrying the trait: admission, parking departure, initial parked, restore, flow import", () => {
  // Parking: every agent seen in any tick (arrivals admitted, the initially parked car departing, arrivals departing) carries it.
  const world = new CorridorWorld({ useEnvLegacy: false });
  world.reset(parkingScene("off"));
  const seen = new Map();
  let frame;
  do {
    frame = world.step();
    for (const [id, trait] of world.driverComfortTraits()) seen.set(id, trait);
  } while (!frame.done);
  assert.ok(["a", "b", "initial"].every(id => seen.has(id)), `saw ${[...seen.keys()]}`);
  for (const [id, trait] of seen) assert.equal(trait, corridorVehicleBraking("car"), `parking ${id}`);
  // Admission through the flow path and restore / flow import (the latter two with and without driver profiles): checked in the
  // admitted-agents and restore tests above; here, none may be missing.
  for (const closedLoop of [{}, { driver_profiles: { seed: 5, vehicle_types: { car: { comfortable_braking_mps2: [1.5, 2.5] } } } }]) {
    const withProfiles = closedLoop.driver_profiles !== undefined;
    const flow = new CorridorWorld({ useEnvLegacy: false });
    flow.reset(flowScene("off", closedLoop));
    // A car, then (20 ticks later, once the first has left the entry) a motorcycle: two admitted agents of two classes.
    flow.step({ arrivals: [flowCar("c1")], receiving_slots: 2 });
    for (let i = 0; i < 20; i++) flow.step({ receiving_slots: 2 });
    flow.step({ arrivals: [flowCar("m1", "motorcycle")], receiving_slots: 2 });
    for (let i = 0; i < 4; i++) flow.step({ receiving_slots: 2 });
    const before = flow.driverComfortTraits();
    assert.deepEqual([...before.keys()].sort(), ["c1", "m1"], "both agents are active");
    const checkpoint = JSON.parse(JSON.stringify(flow.checkpointExactFlow()));
    const exact = new CorridorWorld({ useEnvLegacy: false });
    exact.restoreExactFlow(flowScene("off", closedLoop), checkpoint);
    const rows = checkpoint.active.map(row => ({ ...row, lane_id: "main", s_m: row.position, speed_mps: row.speed_mps }));
    const imported = new CorridorWorld({ useEnvLegacy: false });
    imported.restoreFlow(flowScene("off", closedLoop), { tick: checkpoint.tick, start_lane_id: "main", end_lane_id: "out", pending: [], active: rows });
    for (const [name, w] of [["admitted", flow], ["restored", exact], ["imported", imported]]) {
      const traits = w.driverComfortTraits();
      assert.deepEqual([...traits.keys()].sort(), ["c1", "m1"], name);
      for (const [id, trait] of traits) assert.ok(Number.isFinite(trait), `${name} ${id}`);
      assert.equal(traits.get("m1"), corridorVehicleBraking("motorcycle"), `${name} motorcycle: the capability`);
      if (withProfiles) assert.ok(traits.get("c1") >= 1.5 && traits.get("c1") <= 2.5 && traits.get("c1") < corridorVehicleBraking("car"), `${name} car: the drawn comfort`);
      else assert.equal(traits.get("c1"), corridorVehicleBraking("car"), `${name} car: the capability`);
    }
  }
});
