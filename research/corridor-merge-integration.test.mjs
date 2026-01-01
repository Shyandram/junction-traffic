// G27 1b C-MZ1 MZ-6 Stage A: the merge-zone arbitration inside the live world step (plan docs/superpowers/plans/2026-12-03-c-mz1-mz6-integration-plan.md, rev 3, GO
// 2026-12-03). The switch closed_loop.merge_arbitration = "c-mz1" (opt-in until MZ-9). Live = prototype (research/corridor-merge-lookahead.mjs runArbiter) on the
// corpus is the acceptance; the tests are T0-T7 and T7b of the plan.
// Both backends: JS (JUNCTION_NATIVE_CORE unset) and native (set to the built addon).
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";

import { arbitratedScenario, CorridorWorld } from "./corridor-world.mjs";
import { corpusSceneJson, corpusScenes, initialRows } from "./corridor-merge-corpus.mjs";
import { oracleSceneJson } from "./corridor-merge-oracle.mjs";

const SWITCH = "c-mz1";
const withSwitch = json => ({ ...json, manifest: { ...json.manifest, closed_loop: { ...json.manifest.closed_loop, merge_arbitration: SWITCH } } });
const exitLane = json => json.map.lanes.find(lane => lane.successors.length === 0).id;
const flowOf = (row, json) => ({ tick: 1, start_lane_id: row.vehicles[0][1], end_lane_id: exitLane(json), active: initialRows(row), pending: [] });
const core = corpusScenes({ tier: "core", raw: true }), full = corpusScenes({ tier: "full", raw: true });

// --- T0: the arbitrated zones are removed from the prepared map (plan 2.1; S1, G2) ----------------------------------------------------------------------------------
test("T0: with the switch on, the scenario the world prepares is the prototype's scenario: the full JSON equals oracleSceneJson (every core and full corpus scene)", () => {
  for (const row of [...core, ...full]) {
    const corpus = corpusSceneJson(row), { effective, config } = arbitratedScenario(withSwitch(corpus));
    // the full digest: the whole scenario JSON prepareScenario reads, with exactly closed_loop.merge_arbitration and the arbiter config excluded (by name: the first is
    // removed from the effective manifest, the second is not part of it)
    assert.deepEqual(effective, oracleSceneJson(row), row.id);
    assert.equal(config.mode, SWITCH);
    assert.deepEqual(config.zones, corpus.map.merge_zones, `${row.id}: the zone list lives only in the arbiter config`);
    assert.deepEqual([...config.targets].sort(), [...new Set(corpus.map.merge_zones.map(zone => zone.target_lane_id))].sort());
  }
});

test("T0: without the switch the scenario is unchanged (same object), and an unknown switch value is refused", () => {
  const json = corpusSceneJson(core[0]);
  const { effective, config } = arbitratedScenario(json);
  assert.equal(effective, json);
  assert.equal(config, null);
  assert.throws(() => arbitratedScenario({ ...json, manifest: { ...json.manifest, closed_loop: { ...json.manifest.closed_loop, merge_arbitration: "c-mz2" } } }), /merge_arbitration/);
});

test("T0 lint: every prepareScenario call in corridor-world.mjs reads the arbitrated scenario, and merge-zone state is read only from the prepared scenario", () => {
  const source = readFileSync(new URL("./corridor-world.mjs", import.meta.url), "utf8");
  const calls = [...source.matchAll(/prepareScenario\(([^,)]*)/g)];
  assert.ok(calls.length >= 4);
  for (const match of calls.slice(1)) { // [0] is the definition
    assert.equal(match[1].trim(), "arbitrated", "prepareScenario must read the arbitrated scenario");
    assert.match(source.slice(Math.max(0, match.index - 200), match.index), /const arbitrated = arbitratedScenario\(scenario, \{ records: !this\.#useEnvLegacy \}\);\n\s*(const prepared = |this\.#initialize\()$/,
      "the argument is the arbitrated scenario of the call's own scenario");
  }
  // merge_zones is read once, inside prepareScenario (mergeClearances), from the prepared (arbitrated) map; the motion fields come from the prepared mergeGuard
  const lines = source.split("\n");
  const start = lines.findIndex(line => line.startsWith("function prepareScenario(")), end = lines.findIndex((line, index) => index > start && line === "}");
  for (const [index, line] of lines.entries()) {
    if (/merge_zones/.test(line) && !line.trimStart().startsWith("//") && !line.trimStart().startsWith("*")) {
      assert.ok(index > start && index < end || /arbitratedScenario|function arbitratedScenario|config/.test(line) || lines.slice(Math.max(0, index - 30), index).some(text => text.startsWith("export function arbitratedScenario(")),
        `merge_zones read outside prepareScenario / arbitratedScenario at line ${index + 1}`);
    }
    for (const name of ["mergeOwners", "mergeEntries", "mergeYieldCaps", "zipperClearances"]) {
      if (new RegExp(`\\b${name}\\b\\s*=`).test(line)) assert.doesNotMatch(line, /\bmap\.|scenario\.map|json\.map/, `${name} computed from a raw map at line ${index + 1}`);
    }
  }
});

test("T0: bare-junction arbitration is disabled only for the seams of arbitrated zones (a seam into another lane keeps it)", () => {
  // corpus scenes: every seam is a zone target, so the bare-junction plan is empty, as in the prototype world (testUncontrolledSeams)
  const row = core.find(entry => entry.family === "c-cd1");
  const world = new CorridorWorld();
  world.restoreFlow(withSwitch(corpusSceneJson(row)), flowOf(row, corpusSceneJson(row)));
  assert.deepEqual([...world.arbitrationForTest().coveredSeams].sort(), [...new Set(corpusSceneJson(row).map.merge_zones.map(zone => zone.target_lane_id))].sort());
});

// --- T4: switch off, and record-writing entry points cannot set it (plan 2.7) ----------------------------------------------------------------------------------------
test("T4: a world that writes records (useEnvLegacy false) refuses the switch; without the switch the world has no arbitration state", () => {
  const row = core[0], json = corpusSceneJson(row), flow = flowOf(row, json);
  assert.throws(() => new CorridorWorld({ useEnvLegacy: false }).restoreFlow(withSwitch(json), flow), /merge_arbitration/);
  const plain = new CorridorWorld();
  plain.restoreFlow(json, flow);
  assert.equal(plain.arbitrationForTest(), null);
});

// --- the arbiter's own cap channel (plan 2.2; R2, S2, S5) --------------------------------------------------------------------------------------------------------------
test("arbiter channel: stepWithArbiterCaps moves bodies exactly as one harness map min(harness, arbiter) would; reports keep the two apart; an inactive id is ignored, not thrown", () => {
  const row = core.find(entry => entry.family === "c-cd1"), json = oracleSceneJson(row), flow = flowOf(row, json);
  const merged = new CorridorWorld({ testUncontrolledSeams: true }), split = new CorridorWorld({ testUncontrolledSeams: true });
  merged.restoreFlow(json, flow);
  split.restoreFlow(json, flow);
  const ids = row.vehicles.map(([id]) => id);
  for (let step = 0; step < 40; step++) {
    const harness = new Map([[ids[0], 6 + (step % 3)]]), arbiter = new Map([[ids[0], 7], [ids[1], step < 20 ? 0 : 9], ["no-such-body", 0]]);
    const min = new Map(harness);
    for (const [id, cap] of arbiter) if (id !== "no-such-body") min.set(id, Math.min(min.get(id) ?? Infinity, cap));
    const a = merged.step({ speed_caps: [...min].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps })) });
    const b = split.stepWithArbiterCaps({ speed_caps: [...harness].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps })) }, arbiter);
    const pose = frame => JSON.stringify(frame.observation.agents.map(agent => [agent.id, agent.lane_id, agent.s_m, agent.velocity_mps]));
    assert.equal(pose(b), pose(a), `step ${step}: the bodies move as under the merged map`);
    for (const [id, event] of Object.entries(b.applied_actions)) {
      assert.equal(event.requested_speed_cap_mps, harness.get(id), `step ${step} ${id}: requested_speed_cap_mps is the harness value only`);
      assert.equal(event.arbiter_speed_cap_mps, arbiter.get(id), `step ${step} ${id}: arbiter_speed_cap_mps is the arbiter's value`);
    }
  }
  assert.ok(split.arbitrationIgnoredForTest().length > 0 && split.arbitrationIgnoredForTest().every(entry => entry.agent_id === "no-such-body"), "the inactive id is logged as ignored");
});

// --- T1 / T2: live = prototype (plan 7) ----------------------------------------------------------------------------------------------------------------------------
import "./corridor-merge-arbitration.mjs";
import { actionsFor } from "./corridor-merge-corpus.mjs";
import { arbiterScene, defaultBudget, frameKey, regionProblems, runArbiter } from "./corridor-merge-lookahead.mjs";
import { createCorridorLoadScenario } from "./corridor-load-benchmark.mjs";

const byId = (a, b) => (a.id < b.id ? -1 : Number(a.id !== b.id));
const levelsInput = (row, step, previous) => {
  const caps = new Map();
  for (const { agent_id, max_speed_mps } of actionsFor(row.actions, step, step === 0 ? null : previous).speed_caps ?? []) caps.set(agent_id, Math.min(caps.get(agent_id) ?? Infinity, max_speed_mps));
  return [...caps].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps }));
};
/** The live run of a corpus scene: the switch on, the scene's harness levels as speed_caps, the same stop rules as the prototype. */
export function runLive(row, order, { levels = null, onFrame = null } = {}) {
  const corpus = corpusSceneJson(row), rows = initialRows(row), world = new CorridorWorld();
  const observation = world.restoreFlow(withSwitch(corpus), { ...flowOf(row, corpus), active: order.map(index => rows[index]) });
  let previous = observation.agents.toSorted(byId);
  const frames = [], applied = [], uncontrolled = [];
  for (let step = 0; step < row.steps; step++) {
    const speedCaps = levels ? [...levels(step, previous)].map(([agent_id, max_speed_mps]) => ({ agent_id, max_speed_mps })) : levelsInput(row, step, previous);
    const frame = world.step({ speed_caps: speedCaps });
    // S5: the arbiter caps only bodies of the step-start observation that are under longitudinal control (an excluded body is an obstacle with no action)
    for (const [id, event] of Object.entries(frame.applied_actions)) if (event.arbiter_speed_cap_mps !== undefined && !previous.some(agent => agent.id === id)) uncontrolled.push(`${step}:${id}`);
    frames.push(frameKey(frame));
    applied.push(JSON.stringify(frame.applied_actions));
    previous = structuredClone(frame.observation.agents).toSorted(byId);
    const stop = frame.events.some(event => event.type === "vehicle_contact") || frame.done || !previous.length;
    onFrame?.(step, frame, world); // after everything this driver reads from the frame: a mutating caller changes only its own object
    if (stop) break;
  }
  return { frames, applied, uncontrolled, session: world.arbitrationForTest().session, ignored: world.arbitrationIgnoredForTest() };
}
const comparable = result => ({
  decisions: result.decisions,
  searches: result.searches.map(({ wallMs, ...rest }) => rest),
  ended: result.ended, invalidations: result.invalidations, standoffs: result.standoffs, standoffsWithB: result.standoffsWithB, unreported: result.unreported,
  equality: result.equality, heldRestChecks: result.heldRestChecks, joints: result.joints, lateInvolvement: result.lateInvolvement, regenerations: result.regenerations,
});
export function compareLive(row, order, { levels = null, onFrame = null } = {}) {
  const appliedPrototype = [];
  const prototype = runArbiter(row, { order, ...(levels && { levels }), onFrame: (step, frame) => appliedPrototype.push(JSON.stringify(frame.applied_actions)) });
  const live = runLive(row, order, { levels, onFrame });
  const mismatches = [];
  const firstFrame = live.frames.findIndex((key, index) => key !== prototype.frames[index]);
  if (live.frames.length !== prototype.frames.length || firstFrame >= 0) mismatches.push(`frames: first difference at step ${firstFrame} (lengths ${live.frames.length}/${prototype.frames.length})`);
  const firstApplied = live.applied.findIndex((key, index) => key !== appliedPrototype[index]);
  if (firstApplied >= 0) mismatches.push(`applied_actions: first difference at step ${firstApplied}`);
  try { assert.deepEqual(comparable(live.session), comparable(prototype)); } catch (error) { mismatches.push(`record: ${error.message.split("\n").slice(0, 12).join(" ")}`); }
  if (live.uncontrolled.length) mismatches.push(`S5: arbiter caps on bodies outside the step-start observation: ${live.uncontrolled.join(",")}`);
  if (live.ignored.length) mismatches.push(`ignored arbiter caps: ${JSON.stringify(live.ignored)}`);
  if (live.session.equality.divergences.length) mismatches.push("A14 divergences");
  if (live.session.unreported.length) mismatches.push("unreported overlaps");
  return { mismatches, live };
}

test("T1: live = prototype on the core corpus, both orders: identical frames, applied_actions, decision record and search statistics; 0 divergences, 0 unreported, no ignored cap", t => {
  const failing = [];
  for (const row of core) for (const [name, order] of [["listed", row.vehicles.map((_, index) => index)], ["reversed", row.vehicles.map((_, index) => index).reverse()]]) {
    const { mismatches } = compareLive(row, order);
    if (mismatches.length) { failing.push(`${row.id} ${name}: ${mismatches.join("; ")}`); t.diagnostic(failing.at(-1)); }
  }
  assert.deepEqual(failing, []);
});

const permutations = list => list.length <= 1 ? [list] : list.flatMap((item, index) => permutations([...list.slice(0, index), ...list.slice(index + 1)]).map(rest => [item, ...rest]));
// the K1 scenes are named by the oracle's expectations (realised.completes = "F"); the raw rows are played
const K1_PLATOON = corpusScenes({ tier: "full" }).filter(row => row.realised?.completes === "F").map(row => full.find(entry => entry.id === row.id));
const K1_GRID = ["grid:exclusive H=10 off=1 bf=28.5@0.5", "grid:approach_following H=10 off=1 bf=28.5@0.5", "grid:exclusive H=8 off=3 bf=28.5@0.5",
  "grid:approach_following H=8 off=3 bf=28.5@0.5"].map(id => full.find(row => row.id === id));
const K1_LEAD = "platoon:exclusive H=10 bf=29.6/5 b2=17.6/10 cf=17";

test("T2: the 11 K1 scenes live, every order: live = prototype, every body completes without contact; LEAD as in the prototype (b-feeder (8, 15) / c-ramp (8, 4))", t => {
  assert.equal(K1_PLATOON.length, 7);
  assert.ok([...K1_PLATOON, ...K1_GRID].every(Boolean));
  const failing = [];
  for (const row of [...K1_PLATOON, ...K1_GRID]) for (const order of permutations(row.vehicles.map((_, index) => index))) {
    const { mismatches, live } = compareLive(row, order);
    const despawned = new Set(live.frames.flatMap(key => JSON.parse(key)[0].map(text => JSON.parse(text)).filter(event => event.type === "despawn").map(event => event.agent_id)));
    if (live.session.ended !== "end" || !row.vehicles.every(([id]) => despawned.has(id))) mismatches.push(`does not complete (${live.session.ended})`);
    // listed order: the LEAD commits of the prototype tests (corridor-merge-lookahead.test.mjs, Q12 option 1); other orders are held to live = prototype
    const leads = live.session.decisions.filter(decision => decision.lead).map(decision => `${decision.step}:${decision.lead.id}(${decision.lead.c},${decision.lead.t})`);
    const listed = order.every((value, index) => value === index);
    const expected = row.id.startsWith("grid:") ? ["2:c-ramp(8,4)"] : row.id.includes("cf=17.9") ? [] : ["0:b-feeder(8,15)"];
    if (listed && JSON.stringify(leads) !== JSON.stringify(expected)) mismatches.push(`LEAD commits ${JSON.stringify(leads)}, expected ${JSON.stringify(expected)}`);
    if (mismatches.length) { failing.push(`${row.id} [${order}]: ${mismatches.join("; ")}`); t.diagnostic(failing.at(-1)); }
  }
  assert.deepEqual(failing, []);
});

// --- T3: forks of an integrated world (plan 7; R4, R6, R9, S4, S7) ------------------------------------------------------------------------------------------------
test("T3: a fork taken mid-plan carries the session and the step counter; fork-then-step equals step; a replayed step opens no search; a caller's mutation of a frame changes nothing", () => {
  const row = full.find(entry => entry.id === K1_LEAD), order = row.vehicles.map((_, index) => index);
  const reference = runLive(row, order);
  // mutate every published frame after the step: the live run must not change (the world keeps deep-frozen copies)
  const mutated = runLive(row, order, { onFrame: (step, frame) => { for (const agent of frame.observation.agents) { agent.s_m += 100; agent.velocity_mps = [0, 0, 0]; } frame.events.length = 0; } });
  assert.deepEqual(mutated.frames, reference.frames, "the world's own state ignores the caller's mutation of the published frame (S4)");
  assert.deepEqual(mutated.applied, reference.applied);
  assert.deepEqual(mutated.session.decisions, reference.session.decisions);
  // fork at step 5 (the LEAD plan was committed at step 0 and replays until its end tick)
  const corpus = corpusSceneJson(row), world = new CorridorWorld();
  let previous = world.restoreFlow(withSwitch(corpus), flowOf(row, corpus)).agents.toSorted(byId);
  const input = step => ({ speed_caps: levelsInput(row, step, previous) });
  for (let step = 0; step < 5; step++) previous = world.step(input(step)).observation.agents.toSorted(byId);
  assert.equal(world.arbitrationForTest().session.decisions.filter(decision => decision.tier === 2).length, 1, "a tier-2 plan is committed");
  const fork = world.fork();
  const forked = fork.arbitrationForTest();
  assert.equal(forked.step, 5, "the fork carries the arbitrated-step counter (R6)");
  assert.equal(forked.step, world.arbitrationForTest().step);
  const searchesBefore = world.arbitrationForTest().session.searches.length;
  for (let step = 5; step < 15; step++) {
    const a = world.step(input(step)), b = fork.step(input(step));
    assert.equal(frameKey(b), frameKey(a), `step ${step}: fork-then-step equals step`);
    assert.equal(JSON.stringify(b.applied_actions), JSON.stringify(a.applied_actions));
    previous = a.observation.agents.toSorted(byId);
  }
  assert.equal(world.arbitrationForTest().session.searches.length, searchesBefore, "replayed steps open no tier-2 search");
  assert.ok(world.arbitrationForTest().session.decisions.filter(decision => decision.step >= 5).every(decision => decision.tier === "replay" || decision.tier === 1));
});

// --- R11 / S4: a restore mid-plan restarts the session ----------------------------------------------------------------------------------------------------------
test("R11: a restore mid-plan drops every plan and restarts the session; nothing of the dropped plan replays", () => {
  const row = full.find(entry => entry.id === K1_LEAD), corpus = corpusSceneJson(row), world = new CorridorWorld();
  let previous = world.restoreFlow(withSwitch(corpus), flowOf(row, corpus)).agents.toSorted(byId);
  for (let step = 0; step < 5; step++) previous = world.step({ speed_caps: levelsInput(row, step, previous) }).observation.agents.toSorted(byId);
  assert.ok(world.arbitrationForTest().session.decisions.some(decision => decision.tier === "replay"));
  // the exact checkpoint (the flow checkpoint of this scene names route endpoints restoreFlow refuses); MZ-7 adds the arbiter state to it, Stage A restarts the session
  world.restoreExactFlow(withSwitch(corpus), world.checkpointExactFlow());
  const restarted = world.arbitrationForTest();
  assert.equal(restarted.session, null, "the session restarts at the next step");
  assert.equal(restarted.step, 0);
  world.step({ speed_caps: levelsInput(row, 5, previous) });
  const decisions = world.arbitrationForTest().session.decisions;
  assert.ok(decisions.length > 0 && decisions.every(decision => decision.tier !== "replay"), `no replay of the dropped plan: ${JSON.stringify(decisions.map(decision => decision.tier))}`);
});

// --- G3 lint: the live arbitration adds no observe call ---------------------------------------------------------------------------------------------------------
test("G3 lint: #arbitratedStep and #startArbitration call no #observe (the frozen copy is taken from the published observation; side-effect free by construction)", () => {
  const source = readFileSync(new URL("./corridor-world.mjs", import.meta.url), "utf8");
  for (const name of ["#arbitratedStep(actions) {", "#startArbitration(arbitrated, observation) {"]) {
    const start = source.indexOf(`  ${name}`);
    assert.ok(start > 0, name);
    const body = source.slice(start, source.indexOf("\n  }\n", start));
    assert.doesNotMatch(body, /#observe\(/, `${name} calls #observe`);
  }
});

// --- T5: input invalidation, live = prototype (A16 (i) 8) ---------------------------------------------------------------------------------------------------------
test("T5: a harness level change mid-plan invalidates the plan before motion and re-arbitrates, identically live and in the prototype; the arbiter's own caps never invalidate", () => {
  const row = full.find(entry => entry.id === K1_LEAD), order = row.vehicles.map((_, index) => index);
  // c-ramp gets a harness cap of 9 m/s from step 6 (a level change touching the committed plan's closure)
  const levels = (step, previous) => { const caps = new Map(); for (const { agent_id, max_speed_mps } of actionsFor(row.actions, step, step === 0 ? null : previous).speed_caps ?? []) caps.set(agent_id, max_speed_mps); if (step >= 6) caps.set("c-ramp", 9); return caps; };
  assert.deepEqual(compareLive(row, order, { levels }).mismatches, []);
  const live = runLive(row, order, { levels });
  assert.ok(live.session.invalidations.some(entry => entry.step === 6 && entry.kind === "input"), JSON.stringify(live.session.invalidations));
  const plain = runLive(row, order);
  assert.ok(!plain.session.invalidations.some(entry => entry.kind === "input"), "without a harness change no input invalidation (the arbiter's caps are not inputs)");
});

// --- T7: the budget clock (A16 (i) 3) ----------------------------------------------------------------------------------------------------------------------------
// The budgets charge candidates and cloned steps, never time: the clock only measures (wallMs, realStepMs). Two clocks that disagree wildly (one frozen, one that jumps
// by a day at every read) give identical frames and charges; the live world (the default clock, under this test's load) equals both.
test("T7: two different clocks give identical frames, decisions and search charges; the live world equals them", () => {
  const rows = core.filter(row => ["c-aq6c", "cross", "c-aq7-regress"].includes(row.family)).slice(0, 6);
  assert.ok(rows.length > 0);
  let now = 0;
  const frozen = () => 0, jumping = () => (now += 86_400_000);
  for (const row of rows) {
    const order = row.vehicles.map((_, index) => index);
    const a = runArbiter(row, { order, clock: frozen }), b = runArbiter(row, { order, clock: jumping });
    assert.deepEqual(b.frames, a.frames, row.id);
    assert.deepEqual(comparable(b), comparable(a), row.id);
    assert.ok(a.searches.every(search => search.wallMs === 0) && b.searches.every(search => search.wallMs > 0) || a.searches.length === 0, `${row.id}: the clocks really differ`);
    const { mismatches, live } = compareLive(row, order);
    assert.deepEqual(mismatches, [], row.id);
    assert.deepEqual(live.frames, a.frames, row.id);
  }
});

// --- T6: the k* handover (A16 (i) 5), audited mode -----------------------------------------------------------------------------------------------------------------
// Every play of the core corpus and the K1 scenes that commits a tier-2 plan ends it with "clear" (no play of the full tier commits a held_rest plan in audited mode:
// runner 30 R14, held_rest verified 0 in every family). Live = prototype on those plays, and the plan is replayed on consecutive steps from its commit and never at or
// after its end tick (step + k*): the handover leaves the region to the next step's arbitration.
test("T6: clear handover at k*: a committed plan replays on consecutive steps strictly before commit + k*, identically live and in the prototype (audited mode)", t => {
  const plays = [...core.filter(row => ["c-aq6c", "c-aq7-regress", "cross"].includes(row.family)), full.find(entry => entry.id === K1_LEAD),
    full.find(entry => entry.id === "platoon:approach_following H=12 bf=28/10 b2=22/8 cf=17.9"), full.find(entry => entry.id === "grid:exclusive H=10 off=3 bf=28.5@0.5")];
  let plans = 0;
  for (const row of plays) {
    const order = row.vehicles.map((_, index) => index);
    const { mismatches, live } = compareLive(row, order);
    assert.deepEqual(mismatches, [], row.id);
    for (const commit of live.session.decisions.filter(decision => decision.tier === 2)) {
      plans++;
      assert.equal(commit.endKind, "clear", row.id);
      const replays = live.session.decisions.filter(decision => decision.target === commit.target && decision.step > commit.step);
      const run = replays.findIndex((decision, index) => decision.tier !== "replay" || decision.step !== commit.step + 1 + index);
      const replayed = run < 0 ? replays : replays.slice(0, run);
      assert.ok(replayed.length > 0, `${row.id}: the plan is replayed`);
      assert.ok(replayed.every(decision => decision.step < commit.step + commit.k), `${row.id}: no replay at or after commit + k* = ${commit.step + commit.k}`);
      t.diagnostic(`${row.id}: committed at ${commit.step}, k* ${commit.k}, replayed ${replayed.length} steps`);
    }
    assert.equal(live.session.heldRestChecks.length, 0, row.id);
  }
  assert.ok(plans >= 12);
});

// --- T7b: the newcomer extension (plan 4; R10, G1) ---------------------------------------------------------------------------------------------------------------
// The fixture (full tier, found by scanning platoon774 on runner 30): a tier-2 plan for "out" is committed at step 0 and b2 joins it as tail at step 8.
const NEWCOMER = "platoon:approach_following H=8 bf=29.6/5 b2=17.6/5 cf=21.9";
test("T7b: a newcomer joining mid-plan regenerates the reference from the join step (verified, charged), A14 then covers it at every replayed step; live = prototype", t => {
  const row = full.find(entry => entry.id === NEWCOMER);
  for (const order of [row.vehicles.map((_, index) => index), row.vehicles.map((_, index) => index).reverse()]) {
    const { mismatches, live } = compareLive(row, order);
    assert.deepEqual(mismatches, [], `${row.id} [${order}]`);
    const { decisions, regenerations, equality } = live.session;
    const commit = decisions.find(decision => decision.tier === 2), join = decisions.find(decision => decision.appended?.length);
    assert.deepEqual([commit.step, join.step, join.appended], [0, 8, ["b2"]]);
    assert.equal(regenerations.length, 1);
    const [regeneration] = regenerations;
    assert.deepEqual([regeneration.step, regeneration.target, regeneration.appended, regeneration.verdict], [8, "out", ["b2"], "verified"]);
    assert.ok(regeneration.steps > 0, "the regeneration is charged to the join step's B_steps");
    const replayed = decisions.filter(decision => decision.target === "out" && decision.tier === "replay").map(decision => decision.step);
    assert.ok(replayed.filter(step => step >= 8).length > 0);
    // the plan stays committed (and compared) while tier 1 or the replay decides the region: steps 0-8 before the join, more after it
    assert.ok(equality.checks > 9 && equality.checks >= replayed.length + 1, `A14 compares after the join (${equality.checks} checks)`);
    assert.deepEqual(equality.divergences, []);
    t.diagnostic(`[${order}]: ${equality.checks} checks; commit k* ${commit.k}; regenerated at 8 with k* ${regeneration.k} (end step ${8 + regeneration.k} vs ${commit.k}); ${regeneration.steps} steps`);
  }
});

test("T7b: a newcomer whose extended plan does not verify drops the plan before motion; the region re-arbitrates in the same step (no replay at or after the join)", () => {
  const row = full.find(entry => entry.id === NEWCOMER);
  // every budget after the step-0 search is starved (one cloned step): the regeneration at the join ends unknown ("budget")
  let calls = 0;
  const budget = () => (calls++ === 0 ? defaultBudget() : { steps: 1, candidates: 10_000 });
  const run = runArbiter(row, { budget });
  const at8 = run.decisions.filter(decision => decision.step === 8 && decision.target === "out");
  assert.equal(run.regenerations[0]?.verdict, "unknown");
  assert.deepEqual(run.invalidations.filter(entry => entry.kind === "newcomer").map(entry => [entry.step, entry.target]), [[8, "out"]]);
  assert.ok(at8.length === 1 && at8[0].tier !== "replay" && !at8[0].appended, JSON.stringify(at8));
  assert.ok(!run.decisions.some(decision => decision.step >= 8 && decision.tier === "replay"), "nothing of the dropped plan replays");
});

// --- A6: demand-fed involvement (controller ruling 2026-12-04) --------------------------------------------------------------------------------------------------
// The load benchmark's bodies all come from demand after the session starts. Each one's route is its own route lane ids (learned when it first appears), so it
// becomes an arbitration subject; within an approach the queue is the physical order on the approach lane (route frames start where each body entered).
test("A6: bodies spawned after the session start are arbitration subjects; every approach queue is in physical order; no contact (2-corridor load scene)", () => {
  const base = createCorridorLoadScenario({ corridors: 2, connected: true, mode: "open", mergePolicy: "predictive" });
  const world = new CorridorWorld();
  const initial = new Set(world.reset(withSwitch(base)).agents.map(agent => agent.id));
  const subjects = new Set();
  let problems = 0, contacts = 0, engaged = 0;
  for (let step = 0; step < 1600; step++) {
    const frame = world.step();
    contacts += frame.events.filter(event => event.type === "vehicle_contact").length;
    const { row, previous } = world.arbitrationForTest();
    if (!row) continue;
    engaged++;
    const where = new Map(previous.map(agent => [agent.id, agent]));
    for (const problem of regionProblems(row, previous)) {
      problems++;
      for (const [lane, queue] of Object.entries(problem.approaches)) {
        for (const body of queue) subjects.add(body.id);
        // physical order: a body already on the target lane (rear not yet clear) is ahead of every body on the approach; then by s_m on the same lane
        // (a body whose front has reached the approach while its centre is still upstream ranks behind every body whose centre is on the approach)
        const rank = id => [where.get(id).lane_id === problem.target ? 2 : where.get(id).lane_id === lane ? 1 : 0, where.get(id).s_m];
        const physical = queue.map(body => body.id).toSorted((a, b) => rank(b)[0] - rank(a)[0] || rank(b)[1] - rank(a)[1]);
        assert.deepEqual(queue.map(body => body.id), physical, `step ${step}: ${problem.target} ${lane} queue in physical order`);
      }
    }
  }
  assert.equal(contacts, 0);
  assert.ok(engaged > 0 && problems > 0, `the arbiter engages (${engaged} steps, ${problems} region problems)`);
  assert.ok(subjects.size >= 4, `spawned bodies are subjects (${subjects.size})`);
  assert.ok([...subjects].every(id => !initial.has(id)), "every subject was spawned after the session start");
});

// --- spec 4.6 amendment (controller ruling 2026-12-05): the compile report of the safe-line table ----------------------------------------------------------------
test("4.6 report: no (zone, approach, type) is left without a safe line in the core and full corpus or in either load scene (split-rejoin prefix left out)", () => {
  const maps = new Map();
  for (const row of [...core, ...full]) {
    const corpus = corpusSceneJson(row), key = JSON.stringify(corpus.map);
    if (!maps.has(key)) maps.set(key, { id: row.id, json: oracleSceneJson(row), map: corpus.map });
  }
  for (const settings of [{ corridors: 4, connected: true, mode: "detour", mergePolicy: "approach-following" }, { corridors: 4, connected: true, mode: "open", mergePolicy: "predictive" }]) {
    const json = createCorridorLoadScenario(settings);
    maps.set(JSON.stringify(settings), { id: `load ${settings.mode}`, json, map: json.map });
  }
  const listed = [];
  for (const { id, json, map } of maps.values()) {
    const { table } = arbiterScene({ json, corpusMap: map, vehicles: [] });
    for (const row of table.report.noSafeLine) listed.push(`${id}: ${row.target} ${row.approach} ${row.type}`);
  }
  assert.deepEqual(listed, []);
  assert.ok(maps.size >= 3, `${maps.size} distinct maps`);
});

// --- A7: the held_rest live witness (controller ruling 2026-12-04) -----------------------------------------------------------------------------------------------
// A constructed scene (no parameter tuned; found by scanning positions on runner 30): c-aq6/exclusive/hold14's geometry with two moving leaders and one held body
// per approach, each at rest inside the hold distance and behind sigma, held by a harness zero level. The tier-2 plan committed at step 0 ends held_rest at
// k* = 102; with one held body on each approach the component keeps two approaches, so the real run reaches k* and re-validates the certificate every step.
const HELD_REST = (() => {
  const base = core.find(entry => entry.id === "c-aq6/exclusive/hold14/bf25");
  return { ...base, id: "A7/held_rest", vehicles: [["b-feeder", "feeder", 29, 8], ["b2", "feeder", 18.5, 0], ["c-ramp", "ramp", 27, 4], ["c2", "ramp", 18.5, 0]], actions: null, steps: 150 };
})();
const heldLevels = lift => step => new Map([...(lift?.id === "b2" && step >= lift.step ? [] : [["b2", 0]]), ...(lift?.id === "c2" && step >= lift.step ? [] : [["c2", 0]])]);
const ORDERS = row => [row.vehicles.map((_, index) => index), row.vehicles.map((_, index) => index).reverse()];

test("A7: a held_rest plan committed live (audited mode) is re-validated on every real step from k*; the certificate holds to the end; live = prototype", t => {
  for (const order of ORDERS(HELD_REST)) {
    const contacts = [];
    const onFrame = (step, frame) => contacts.push(...frame.events.filter(event => event.type === "vehicle_contact"));
    const { mismatches, live } = compareLive(HELD_REST, order, { levels: heldLevels(null), onFrame });
    assert.deepEqual(mismatches, [], `[${order}]`);
    const plans = live.session.decisions.filter(decision => decision.tier === 2);
    assert.deepEqual(plans.map(decision => [decision.step, decision.target, decision.endKind, decision.k]), [[0, "out", "held_rest", 102]]);
    const checks = live.session.heldRestChecks;
    assert.deepEqual(checks.map(check => check.step), Array.from({ length: 48 }, (_, index) => 102 + index), "re-validated on every real step from k* = 102");
    assert.ok(checks.every(check => check.holds && check.failed === null && check.probe === 1), "the certificate holds at every real step (one probe step each)");
    assert.deepEqual(live.session.invalidations, []);
    assert.deepEqual(contacts, []);
    t.diagnostic(`[${order}]: ${plans[0].label}; ${checks.length} re-validations, all hold`);
  }
});

// Lifting c2 instead (b2 stays held) invalidates the same way, but c2 does not complete: its lock since step 0 is Y behind b2 (b2 P), and b2 stays at rest under the
// harness, so c2 advances to its line and waits there (no contact). That is the lock rule with a harness-held predecessor (reported to the controller, A7), not
// asserted here beyond the invalidation and no contact.
test("A7: lifting a held member's zero level after k* invalidates the held_rest plan before motion; the region re-arbitrates (a released b2 completes); live = prototype", t => {
  for (const id of ["b2", "c2"]) for (const order of ORDERS(HELD_REST)) {
    const row = { ...HELD_REST, steps: 260 }, contacts = [], despawns = new Map();
    const onFrame = (step, frame) => {
      contacts.push(...frame.events.filter(event => event.type === "vehicle_contact"));
      for (const event of frame.events) if (event.type === "despawn") despawns.set(event.agent_id, step);
    };
    const { mismatches, live } = compareLive(row, order, { levels: heldLevels({ id, step: 110 }), onFrame });
    assert.deepEqual(mismatches, [], `${id} [${order}]`);
    const checks = live.session.heldRestChecks;
    assert.deepEqual(checks.map(check => [check.step, check.holds]), Array.from({ length: 8 }, (_, index) => [102 + index, true]), "re-validated and held at 102-109");
    assert.deepEqual(live.session.invalidations, [{ step: 110, target: "out", kind: "input", reason: "level change" }]);
    assert.ok(!live.session.decisions.some(decision => decision.step >= 110 && decision.tier === "replay"), "nothing of the invalidated plan replays");
    assert.deepEqual(contacts, []);
    if (id === "b2") assert.ok(despawns.has("b2"), `b2 completes after its release (${JSON.stringify([...despawns])})`);
    t.diagnostic(`${id} [${order}]: invalidated at 110; ${id} ${despawns.has(id) ? `completes at step ${despawns.get(id)}` : "waits"}`);
  }
});

// --- Stage B, B3: component members (spec 5.7 (3), (4) and section 8; plan section 11) ----------------------------------------------------------------------------------
test("B3: repackRoadOccupancy sorts each segment by (from, owner key), the native index follows the new order, and a member sees only rows below visible_n", async () => {
  const { beginRoadOccupancy, createNativeRoadOccupancy, hasNativeRoadOccupancy, nativeRoadClearance, repackRoadOccupancy } = await import("./corridor-native-occupancy.mjs");
  const segment = { location: { lane_id: "road" } };
  const occupied = beginRoadOccupancy(new Map([[segment, [{ id: "b", from: 10, until: 14 }, { id: "a", from: 10, until: 14 }, { id: "c", from: 20, until: 24 }]]]),
    createNativeRoadOccupancy());
  repackRoadOccupancy(occupied, (x, y) => x.from - y.from || (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  assert.deepEqual(occupied.get(segment).map(row => row.id), ["a", "b", "c"]);
  if (hasNativeRoadOccupancy(occupied)) {
    const route = { parts: [{ segment, offset: 0, end: 100 }] };
    assert.equal(nativeRoadClearance(occupied, route, "self", 0, 40, 1, 1e-8).leader.id, "a", "the equal-gap tie goes to the first row of the packed order");
    assert.equal(nativeRoadClearance(occupied, route, "self", 0, 40, 1, 1e-8, undefined, undefined, new Map([[segment, 0]])).leader, undefined,
      "a member with visible_n 0 on the segment reads no row");
  }
});

test("B3: the members of a step are the involved bodies; each member read covers only rows below the boundary (i3/exclusive, live, both orders)", () => {
  const row = core.find(scene => scene.id === "i3/exclusive");
  const listed = row.vehicles.map((_, index) => index);
  for (const order of [listed, [...listed].reverse()]) {
    const reads = [];
    runLive(row, order, { onFrame: (step, frame, world) => reads.push(...world.arbitrationRowsReadForTest().map(read => [step, ...read])) });
    assert.ok(reads.length, `${order}: no member read`);
    for (const [step, kind, id, , present, visible] of reads) {
      assert.equal(kind, "occupancy");
      assert.ok(row.vehicles.some(([vehicle]) => vehicle === id), `${step}: ${id} is a corpus body`);
      assert.ok(visible <= present, `${order} step ${step}: ${id} reads ${visible} of ${present} rows (rows are only appended after the boundary)`);
    }
  }
});
