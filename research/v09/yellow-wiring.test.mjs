// v0.9 Task 12 (D24, D31, D15, D32, N-017): the yellow-light decision, the personality wiring (comfort deceleration, desired-speed factor) and the
// per-type reaction widths on the C++ core. Synthetic packages only (research/v09/yellow-wiring-support.mjs); no fixture, clip or field data is read.
// Nothing here is a fitted value: the yellow numbers of the prior test come from a literature convention, the rest are test inputs.
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test, { after, before } from "node:test";

import { createEngineStream, engineUniform, normalCdf, ppnd16 } from "../../library/behaviour/index.js";
import { compileV09, exportBehaviourSet } from "./behaviour-quantities.mjs";
import { YELLOW_PRIOR, YELLOW_PRIOR_LABEL, Z90, yellowPriorBlock } from "./yellow-prior.mjs";
import { cppClosedLoop } from "../../parity/amit-run-cpp.mjs";
import { eventsOf, maxDecel, plan, queuePackage, runCppWith, speeds, track, yellowSignals } from "./yellow-wiring-support.mjs";

const skip = process.env.JUNCTION_CORE_CLI ? false : "JUNCTION_CORE_CLI (the core of this worktree) is needed";
const dirs = [];
const scratch = () => { const dir = mkdtempSync(join(tmpdir(), "v09-t12-")); dirs.push(dir); return dir; };
after(() => { for (const dir of dirs) rmSync(dir, { recursive: true, force: true }); });

const yellow = (extra = {}) => ({ model: "critical-time-v1", seed: 5, critical_time_s: { mean_s: 100, sd_s: 0 }, provenance: "[假設]", ...extra });
const withYellow = block => closedLoop => { closedLoop.behaviour = { ...(closedLoop.behaviour ?? {}), yellow_decision: block }; };
const entry = (quantity, key, median, sigma = 0, extra = {}) => ({ engine: "corridor", quantity, level: key === "prior" ? "prior" : "class", key, median, sigma, inventory: ["T12-fixture"], tag: "[假設]", ...extra });
const setOf = entries => exportBehaviourSet(compileV09({ modelVersion: "v09-t12-test", entries }), { seed: 3 });
const framesOf = rows => JSON.stringify(rows.map(row => [row.tick, [...row.agents].map(([id, a]) => [id, a.position, a.speed])]));

// One car at 13 m/s on a 60 m approach, 6 m in at tick 1. The light is green until `onset`, yellow for 30 ticks, then red. The stop line is the lane end.
// At onset 20 the front is 29.3 m from the line (time to the line 2.254 s, braking distance at 4 m/s^2 20.48 m: it can stop); at onset 30 it is 16.3 m
// away (1.254 s: it cannot stop).
let stoppable, tight, shortYellow;
before(async () => {
  stoppable = await queuePackage(scratch(), { cars: 1, duration: 160, speed: 13, arrivalTicks: [1], signals: yellowSignals(20, 30, 160) });
  tight = await queuePackage(scratch(), { cars: 1, duration: 160, speed: 13, arrivalTicks: [1], signals: yellowSignals(30, 30, 160) });
  shortYellow = await queuePackage(scratch(), { cars: 1, duration: 160, speed: 13, arrivalTicks: [1], signals: yellowSignals(20, 5, 160) });
});

const minSpeed = (rows, id) => Math.min(...speeds(rows, id).filter(v => v !== undefined));

test("v09 yellow decision absent equals yellow-is-red", { skip }, async () => {
  for (const [name, manifest] of [["stoppable", stoppable], ["tight", tight]]) {
    const absent = await runCppWith(manifest);
    const neutral = await runCppWith(manifest, withYellow(yellow({ critical_time_s: { mean_s: 0, sd_s: 0 } })));
    assert.equal(framesOf(neutral.rows), framesOf(absent.rows), `${name}: a critical time of 0 (nobody chooses to go) leaves every frame as it was`);
    assert.deepEqual(eventsOf(neutral.events, "red_overrun").map(e => [e.tick, e.light]), eventsOf(absent.events, "red_overrun").map(e => [e.tick, e.light]), name);
    assert.equal(eventsOf(absent.events, "yellow_decision").length, 0, "absent: no decision event");
  }
  const absent = await runCppWith(stoppable);
  assert.equal(minSpeed(absent.rows, "q00"), 0, "yellow is red: a car that can stop stops");
  assert.equal(eventsOf(absent.events, "red_overrun").length, 0);
  const neutral = await runCppWith(stoppable, withYellow(yellow({ critical_time_s: { mean_s: 0, sd_s: 0 } })));
  assert.equal(eventsOf(neutral.events, "yellow_decision").length, 0, "a stop is silent unless emit_stops is on");
});

test("v09 a vehicle that can stop within capability and chooses to pass is flagged only by its critical time", { skip }, async () => {
  const go = await runCppWith(stoppable, withYellow(yellow()));
  const [decision] = eventsOf(go.events, "yellow_decision");
  assert.ok(decision, "one decision event");
  assert.equal(decision.decision, "pass");
  assert.equal(decision.reason, "critical_time", "the only reason is the critical time");
  assert.ok(decision.braking_distance_m <= decision.distance_m, "the physical gate said it could stop");
  assert.ok(decision.time_to_line_s < decision.critical_time_s);
  assert.equal(eventsOf(go.events, "red_overrun").length, 0, "a chosen pass on yellow is no overrun");
  assert.equal(minSpeed(go.rows, "q00"), 13, "it never brakes: neither signal gate holds a committed vehicle");
  const [crossed] = eventsOf(go.events, "yellow_commit_crossed");
  assert.equal(crossed.signal_state, "yellow", "it crossed in yellow");
  // The same car, the same physics: only the critical time moves the decision (time to the line 2.2538 s).
  for (const [critical, want] of [[2.0, "stop"], [2.25, "stop"], [2.26, "pass"], [2.5, "pass"]]) {
    const run = await runCppWith(stoppable, withYellow(yellow({ critical_time_s: { mean_s: critical, sd_s: 0 }, emit_stops: true })));
    const [row] = eventsOf(run.events, "yellow_decision");
    assert.equal(row.decision, want, `critical time ${critical} s`);
    assert.equal(row.reason, "critical_time");
    assert.equal(minSpeed(run.rows, "q00") === 0, want === "stop");
  }
});

test("v09 yellow not-stoppable passes and records red_overrun with light=yellow", { skip }, async () => {
  const absent = await runCppWith(tight);
  const withModule = await runCppWith(tight, withYellow(yellow()));
  const [decision] = eventsOf(withModule.events, "yellow_decision");
  assert.equal(decision.reason, "not_stoppable");
  assert.equal(decision.decision, "pass");
  assert.ok(decision.braking_distance_m > decision.distance_m, "braking distance at capability exceeds the distance");
  // however large the critical time, a vehicle that cannot stop is left to the ordinary mechanism (N-024), module on or off
  assert.equal(framesOf(withModule.rows), framesOf(absent.rows));
  for (const run of [absent, withModule]) {
    const overruns = eventsOf(run.events, "red_overrun");
    assert.equal(overruns.length, 1);
    assert.equal(overruns[0].light, "yellow");
    assert.equal(overruns[0].reason, "signal");
  }
  assert.equal(eventsOf(withModule.events, "yellow_commit_crossed").length, 0, "no commitment: the ordinary gate stays closed");
});

test("v09 a committed vehicle is held by neither signal gate until it crosses, even into red", { skip }, async () => {
  const stopper = await runCppWith(shortYellow);
  assert.equal(minSpeed(stopper.rows, "q00"), 0, "without the module it stops for the yellow of 0.5 s");
  const go = await runCppWith(shortYellow, withYellow(yellow()));
  const [crossed] = eventsOf(go.events, "yellow_commit_crossed");
  assert.equal(crossed.signal_state, "red", "the light of the step that carried it over is recorded");
  assert.equal(minSpeed(go.rows, "q00"), 13);
});

test("v09 yellow critical times are the registered per-vehicle draw: probit of one engine uniform", { skip }, async () => {
  const manifest = await queuePackage(scratch(), { cars: 3, duration: 160, speed: 13, arrivalTicks: [1, 6, 11], signals: yellowSignals(18, 30, 160) });
  const run = await runCppWith(manifest, withYellow(yellow({ seed: 77, critical_time_s: { mean_s: 4, sd_s: 1.2 }, emit_stops: true })));
  const decisions = eventsOf(run.events, "yellow_decision");
  assert.ok(decisions.length >= 2);
  const stream = createEngineStream({ engine: "corridor", seed: 77 });
  const seen = new Set();
  for (const row of decisions) {
    const want = 4 + 1.2 * ppnd16(engineUniform(stream, "engine.corridor.yellow_critical_time", row.agent_id));
    assert.ok(Math.abs(row.critical_time_s - want) <= 1e-12 * want, `${row.agent_id}: ${row.critical_time_s} vs ${want}`);
    assert.equal(row.decision, row.time_to_line_s < row.critical_time_s ? "pass" : "stop");
    seen.add(row.critical_time_s);
  }
  assert.equal(seen.size, decisions.length, "one distinct draw per vehicle");
  // a type row replaces the shared row for that type only
  const typed = await runCppWith(manifest, withYellow(yellow({ seed: 77, critical_time_s: { mean_s: 4, sd_s: 1.2 }, by_type: { car: { mean_s: 9, sd_s: 0 } }, emit_stops: true })));
  assert.ok(eventsOf(typed.events, "yellow_decision").every(row => row.critical_time_s === 9));
});

test("v09 the literature prior is the dilemma-zone convention under a normal critical time, and carries its label", () => {
  assert.equal(YELLOW_PRIOR_LABEL, "文獻先驗，未經台灣資料擬合");
  assert.equal(YELLOW_PRIOR.label, YELLOW_PRIOR_LABEL);
  assert.equal(YELLOW_PRIOR.mean_s, 4);
  assert.ok(Math.abs(Z90 - ppnd16(0.9)) < 1e-12, "the constant is the library's probit(0.9)");
  assert.ok(Math.abs(YELLOW_PRIOR.sd_s - 3 / (2 * ppnd16(0.9))) < 1e-12);
  const stops = ttl => normalCdf((ttl - YELLOW_PRIOR.mean_s) / YELLOW_PRIOR.sd_s);
  assert.ok(Math.abs(stops(5.5) - 0.9) < 1e-9, "90% stop at 5.5 s");
  assert.ok(Math.abs(stops(2.5) - 0.1) < 1e-9, "10% stop at 2.5 s");
  assert.deepEqual(yellowPriorBlock({ seed: 1 }).provenance, "[cited]");
  assert.throws(() => yellowPriorBlock({}), /seed/);
});

test("v09 the literature prior block loads and is OFF unless a scenario carries it", { skip }, async () => {
  const run = await runCppWith(stoppable, withYellow(yellowPriorBlock({ seed: 5, emitStops: true })));
  const [decision] = eventsOf(run.events, "yellow_decision");
  assert.equal(decision.reason, "critical_time");
  assert.equal(decision.decision, decision.time_to_line_s < decision.critical_time_s ? "pass" : "stop");
  assert.ok(decision.critical_time_s > 0 && decision.critical_time_s < 8, "a draw of the prior (mean 4 s, sd 1.17 s)");
  const absent = await runCppWith(stoppable);
  assert.equal(eventsOf(absent.events, "yellow_decision").length, 0, "without the block there is no decision");
});

test("v09 a malformed yellow_decision block is refused by name", { skip }, async () => {
  const bad = [
    [yellow({ provenance: undefined }), /provenance/],
    [yellow({ provenance: "fitted" }), /provenance/],
    [yellow({ critical_time_s: { mean_s: -1, sd_s: 0 } }), /critical_time_s/],
    [yellow({ critical_time_s: { mean_s: 4, sd_s: Number.NaN } }), /critical_time_s|sd_s/],
    [yellow({ model: "logit" }), /model/],
    [yellow({ extra: 1 }), /unknown field/],
    [yellow({ by_type: { tram: { mean_s: 3, sd_s: 1 } } }), /unknown vehicle type/],
    [yellow({ seed: 1.5 }), /seed/],
  ];
  for (const [block, pattern] of bad) {
    await assert.rejects(runCppWith(stoppable, withYellow(block)), pattern, JSON.stringify(block));
  }
});

// --- D15: the comfort deceleration ---------------------------------------------------------------------------------------------------

test("v09 comfort decel is a per-vehicle trait and never exceeds capability", { skip }, async () => {
  const red = await queuePackage(scratch(), { cars: 3, duration: 400, speed: 10, arrivalTicks: [1, 40, 80], signals: plan([["red", 400]], 400) });
  const absent = await runCppWith(red);
  const capability = 4; // the car table value (profile.h), grip 1
  const ids = ["q00", "q01", "q02"];
  for (const id of ids) assert.ok(maxDecel(absent.rows, id) <= capability + 1e-9);
  // a trait above the capability is read as the capability: the run is the run without a trait
  const high = await runCppWith(red, cl => { cl.behaviour_set = setOf([entry("comfort_decel_mps2", "car", 9)]); });
  assert.equal(framesOf(high.rows), framesOf(absent.rows), "a comfort deceleration of 9 m/s^2 is read as the capability (4)");
  // a trait below it makes the planner brake gently: the leader of the queue stays near its trait, and nobody exceeds the capability
  const soft = await runCppWith(red, cl => { cl.behaviour_set = setOf([entry("comfort_decel_mps2", "car", 1.5)]); });
  assert.ok(maxDecel(soft.rows, "q00") < 1.7 && maxDecel(soft.rows, "q00") > 1.2, `leader decelerates near 1.5: ${maxDecel(soft.rows, "q00")}`);
  assert.ok(maxDecel(absent.rows, "q00") > 3.5, "without the trait the planner brakes at the capability");
  for (const id of ids) assert.ok(maxDecel(soft.rows, id) <= capability + 1e-9, `${id} never exceeds the capability`);
  // per vehicle: one draw each (sigma > 0), so the leaders of the queue differ
  const spread = await runCppWith(red, cl => { cl.behaviour_set = setOf([entry("comfort_decel_mps2", "car", 2, 0.3)]); });
  assert.notEqual(maxDecel(spread.rows, "q00"), maxDecel(soft.rows, "q00"));
  for (const id of ids) assert.ok(maxDecel(spread.rows, id) <= capability + 1e-9);
});

// --- D32: the desired-speed factor ---------------------------------------------------------------------------------------------------

test("v09 desired speed factor can exceed the limit only where D32 allows", { skip }, async () => {
  const free = await queuePackage(scratch(), { cars: 1, duration: 300, speed: 8, arrivalTicks: [1], signals: plan([["green", 300]], 300) });
  const factor = value => cl => { cl.behaviour_set = setOf([entry("desired_speed_factor", "prior", value, 0, { tag: "[cited]", citation: "fixture", provenance: {} })]); };
  const top = run => Math.max(...speeds(run.rows, "q00").filter(v => v !== undefined));
  const xs0 = run => track(run.rows, "q00");
  const onApproach = run => Math.max(...speeds(run.rows, "q00").filter((v, i) => xs0(run)[i] !== undefined && xs0(run)[i] < -1)); // the posted limit holds on the approach lane only
  assert.equal(top(await runCppWith(free)), 13, "the arrival's desired speed");
  assert.equal(framesOf((await runCppWith(free, factor(1))).rows), framesOf((await runCppWith(free)).rows), "a factor of exactly 1 changes nothing");
  assert.ok(Math.abs(top(await runCppWith(free, factor(1.2))) - 15.6) < 1e-9, "the factor scales the desired speed, above the scenario's value");
  assert.ok(Math.abs(top(await runCppWith(free, factor(0.8))) - 10.4) < 1e-9);
  // a posted lane limit is scaled with it (D32: the factor multiplies the limit) ...
  const posted = map => { map.lanes.find(lane => lane.id === "approach").speed_limit_mps = 12; };
  assert.ok(Math.abs(onApproach(await runCppWith(free, () => {}, { editMap: posted })) - 12) < 1e-9, "the posted limit holds a vehicle without a factor");
  assert.ok(Math.abs(onApproach(await runCppWith(free, factor(1.2), { editMap: posted })) - 14.4) < 1e-9, "12 m/s x 1.2");
  // ... and the hard caps are not: a junction movement limit holds a vehicle with a factor above 1 (it slows down before the movement and stays under it)
  const movementLimited = map => { map.movements[0].speed_limit_mps = 10; };
  const limited = await runCppWith(free, factor(1.2), { editMap: movementLimited });
  const xs = track(limited.rows, "q00");
  const onMovement = speeds(limited.rows, "q00").filter((v, i) => xs[i] !== undefined && xs[i] > 0 && xs[i] < 30);
  assert.ok(onMovement.length > 10 && Math.max(...onMovement) <= 10 + 1e-9, `on the movement: ${Math.max(...onMovement)}`);
});

// --- N-017: the reaction widths by vehicle type -------------------------------------------------------------------------------------

test("v09 reaction widths by vehicle type: absent by_type is the shared width, a type row moves that type only", { skip }, async () => {
  const types = kind => Array.from({ length: 4 }, () => kind);
  const cars = await queuePackage(scratch(), { cars: 4, types: types("car"), duration: 400, speed: 10, arrivalTicks: [1, 40, 80, 120], signals: plan([["red", 400]], 400) });
  const bikes = await queuePackage(scratch(), { cars: 4, types: types("motorcycle"), duration: 400, speed: 10, arrivalTicks: [1, 40, 80, 120], signals: plan([["red", 400]], 400) });
  const interaction = byType => cl => { cl.interaction = { version: "g32-v1", reaction: true, params: { seed: 9, ...(byType ? { by_type: byType } : {}) } }; };
  for (const manifest of [cars, bikes]) {
    const shared = await runCppWith(manifest, interaction(undefined));
    assert.equal(framesOf((await runCppWith(manifest, interaction({}))).rows), framesOf(shared.rows), "an empty by_type row set is the shared widths");
    assert.equal(framesOf((await runCppWith(manifest, interaction({ car: { reaction_time_log_sigma: 0.25 } }))).rows), framesOf(shared.rows), "a row that repeats the shared value changes nothing");
  }
  const wide = { car: { reaction_time_median_s: 1.1, reaction_time_log_sigma: 0.5 } };
  const carsShared = await runCppWith(cars, interaction(undefined));
  const carsWide = await runCppWith(cars, interaction(wide));
  assert.notEqual(framesOf(carsWide.rows), framesOf(carsShared.rows), "a car row changes the cars");
  const bikesShared = await runCppWith(bikes, interaction(undefined));
  assert.equal(framesOf((await runCppWith(bikes, interaction(wide))).rows), framesOf(bikesShared.rows), "and leaves the motorcycles as they were");
  await assert.rejects(runCppWith(cars, interaction({ tram: { reaction_time_log_sigma: 0.1 } })), /by_type/);
  await assert.rejects(runCppWith(cars, interaction({ car: { reaction_time_log_sigma: -1 } })), /reaction_time_log_sigma/);
});

test("v09 the C++ scoring line passes a yellow_decision block and a behaviour_set through next to the setback and start keys", () => {
  const block = yellowPriorBlock({ seed: 3 });
  const closed = cppClosedLoop({ model: "lane-following-v1", signal_stop_setback_m: 1 }, { behaviour: { yellow_decision: block }, behaviour_set: { seed: 1 } });
  assert.deepEqual(closed.behaviour, { yellow_decision: block, signal_stop: { setback_m: 1 } });
  assert.deepEqual(closed.behaviour_set, { seed: 1 });
  assert.equal(cppClosedLoop({ model: "lane-following-v1" }, {}).behaviour, undefined, "nothing set: no behaviour block");
});
