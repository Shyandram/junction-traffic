// G32 v0.3 Task 9c: acceptance of the 18 "A" matrix cells with closed_loop.interaction enabled (the ON group). One seed per cell, one cell
// per test, on the installed C++ core (JUNCTION_CORE_CLI) with the native addon (JUNCTION_NATIVE_CORE: it samples the traits the checks
// compare to). The OFF group (port/suite/v1/v1.test.mjs) keeps its expectations; nothing here loosens them.
import assert from "node:assert/strict";
import test from "node:test";

import { runBenchV1 } from "../../port/bench-v1.mjs";
import { Episode } from "../../port/episode.mjs";
import { createPlanner } from "../../port/planners/event.mjs";
import { MATRIX_TEMPLATES, buildScenario } from "../../port/suite/v1/index.mjs";
import { buildCell } from "../../port/suite/v1/matrix.mjs";
import { nativeCore } from "../../physics/native-core.js";
import { CELL_ON, evaluateCellOn, modelCollisions } from "./v1-checks-on.mjs";
import { evaluateCell } from "./v1-checks.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI && nativeCore?.sampleReactionTraits ? false : "JUNCTION_CORE_CLI and JUNCTION_NATIVE_CORE are needed";
const SEED = 1;
const ENGINE = { source_sha256: "a".repeat(64), native_core_sha256: null, git_commit: null, git_dirty: null };
const A_CELLS = ["E3", "E4", "E5", "E6", "L1", "L3", "L4", "L5", "L6", "S3", "S4", "S5", "S6", "R4", "R5", "N5", "P5", "P7"];
const B_CELLS = ["E1", "E2", "L2", "S1", "S2", "R2", "N2"];
const LATERAL_CELLS = ["E1", "E2", "L2", "S1", "S2", "R2"]; // N2 is a scripted oncoming body: no lateral command
const ALL = [...A_CELLS, ...B_CELLS];

function run(id, interaction, seed = SEED) {
  const build = buildScenario(id, seed, { interaction });
  const episode = new Episode({ build, backend: "cpp" });
  const policy = createPlanner({ build });
  let result = episode.reset();
  while (!episode.ended) result = episode.step(policy.act(result.obs));
  return { build, episode, frames: episode.frames(), endReason: episode.endReason };
}

test("ON builds: the interaction block, the override on the scripted braking car only, OFF builds untouched", () => {
  assert.deepEqual(Object.keys(CELL_ON).sort(), [...ALL].sort());
  for (const template of MATRIX_TEMPLATES) {
    const off = buildScenario(template.id, SEED), on = buildScenario(template.id, SEED, { interaction: "on" });
    assert.equal(buildScenario(template.id, SEED, { interaction: "off" }).scenarioSha256, off.scenarioSha256, `${template.id}: OFF is the default and unchanged`);
    // OFF: the switch is absent, except the 9b lateral cells where only `lateral` is on (the OFF group's own state)
    if (LATERAL_CELLS.includes(template.cell)) assert.deepEqual(off.scenario.manifest.closed_loop.interaction, { version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true });
    else assert.ok(!Object.hasOwn(off.scenario.manifest.closed_loop, "interaction"), "OFF has no switch");
    const block = on.scenario.manifest.closed_loop.interaction;
    assert.deepEqual(block, on.interactionBlock);
    assert.equal(block.version, "g32-v1");
    assert.deepEqual({ lateral: block.lateral, reaction: block.reaction, jerk: block.jerk, intrusion: block.intrusion, sidestep: block.sidestep },
      { lateral: LATERAL_CELLS.includes(template.cell), reaction: true, jerk: true, intrusion: true, sidestep: true }, `${template.id}: lateral on only where a lateral command is sent`);
    assert.equal(block.params.seed, SEED);
    assert.notEqual(on.scenarioSha256, off.scenarioSha256);
    assert.notEqual(buildScenario(template.id, 2, { interaction: "on" }).scenarioSha256, on.scenarioSha256, "the master seed is the trait seed");
    // the same arrivals and schedule: only the manifest block differs
    assert.deepEqual([...on.schedule], [...off.schedule]);
    const hardBrake = ["E3", "L3", "S3"].includes(template.cell);
    if (hardBrake) assert.deepEqual(block.params.max_decel_override_mps2, { [template.roles.braker]: 6 }, `${template.id}: the override names the braking car only`);
    else assert.ok(!Object.hasOwn(block.params, "max_decel_override_mps2"), `${template.id}: no override`);
    for (const [key, entry] of Object.entries(template.provenanceOn)) assert.ok(Object.hasOwn(entry, "source") || Object.hasOwn(entry, "assumed"), `${template.id} ${key}`);
  }
  // a v0 template runs ON with the same block, lateral off, and its hash changes with it
  const v0Off = buildScenario("narrow-road/meeting", 1), v0On = buildScenario("narrow-road/meeting", 1, { interaction: "on" });
  assert.equal(v0On.scenario.manifest.closed_loop.interaction.reaction, true);
  assert.equal(v0On.scenario.manifest.closed_loop.interaction.lateral, false);
  assert.notEqual(v0On.scenarioSha256, v0Off.scenarioSha256);
  assert.ok(!Object.hasOwn(v0Off.scenario.manifest.closed_loop, "interaction"));
});

for (const cell of ALL) {
  const template = MATRIX_TEMPLATES.find(item => item.cell === cell);
  test(`${cell} ON: bounds, model collisions, reaction delay`, { skip }, t => {
    const { build, frames, endReason } = run(template.id, "on");
    const result = evaluateCellOn(cell, frames, { roles: build.roles, endReason, build });
    const failed = result.assertions.filter(item => item.ok === false);
    assert.deepEqual(failed, [], `${cell}: ${result.failed.join(", ")}`);
    const hardNames = result.assertions.filter(item => item.kind === "hard").map(item => item.name);
    for (const name of ["decel_within_capability", "jerk_within_trait", "model_collisions_zero", B_CELLS.includes(cell) ? "overruns_exogenous" : "no_false_intrusion"]) assert.ok(hardNames.includes(name), `${cell} checks ${name}`);
    if (CELL_ON[cell].stimulus) assert.ok(hardNames.some(name => name.endsWith("_reaction_delay")), `${cell} checks a reaction delay`);
    const cars = result.assertions.filter(item => item.name.startsWith("agent_"));
    const delays = result.assertions.filter(item => item.name.endsWith("_reaction_delay")).map(item => `${item.observed.observer} ${item.observed.delay_ticks} ticks (trait ${item.observed.reaction_time_s} s)`);
    t.diagnostic(`${cell}: ${cars.map(item => `${item.name.slice(6)} peak ${item.observed.peak_decel_mps2} m/s2 jerk ${item.observed.peak_brake_jerk_mps3} m/s3`).join("; ")}; ${delays.join("; ") || "no observer"}; end ${endReason}`);
  });
}

// The variants of the 9b factories (`make(offset)`, `make(gap)`): 0.3, 0.5, 1.0 m nudges and 0.6, 0.8, 1.0, 1.5 s cut-in gaps. The 1.0 m nudge and the
// 0.8 s gap are the suite's own templates. Hard bounds and 0 model collisions hold for all; the K3 detection depends on the offset.
const VARIANTS = { E1: ["e1-ego-cut-in", [0.6, 0.8, 1.0, 1.5]], S1: ["s1-side-cut-in", [0.6, 0.8, 1.0, 1.5]], E2: ["e2-ego-nudge", [0.3, 0.5, 1.0]],
  L2: ["l2-lead-nudge", [0.3, 0.5, 1.0]], S2: ["s2-side-nudge", [0.3, 0.5, 1.0]], R2: ["r2-rear-nudge", [0.3, 0.5, 1.0]], N2: ["n2-oncoming-nudge", [0.3, 0.5, 1.0]] };
for (const [cell, [file, values]] of Object.entries(VARIANTS)) {
  test(`${cell} ON variants ${values.join(", ")}: bounds, model collisions, K3 detection`, { skip }, async t => {
    const { make } = await import(`../../port/suite/v1/scenarios/${file}.mjs`);
    const rows = [];
    for (const value of values) {
      const build = buildCell(make(value), SEED, { interaction: "on" });
      const episode = new Episode({ build, backend: "cpp" });
      const policy = createPlanner({ build });
      let result = episode.reset();
      while (!episode.ended) result = episode.step(policy.act(result.obs));
      const frames = episode.frames();
      const checked = evaluateCellOn(cell, frames, { roles: build.roles, endReason: episode.endReason, build });
      assert.deepEqual(checked.assertions.filter(item => item.ok === false), [], `${cell} ${value}: ${checked.failed.join(", ")}`);
      const detected = frames.flatMap(frame => frame.events ?? []).filter(event => event.type === "interaction_intrusion").map(event => event.agent_id);
      const nudge = !["E1", "S1"].includes(cell);
      if (nudge && value <= 0.3) assert.deepEqual(detected, [], `${cell} ${value} m: below the threshold, no detection`);
      if (!nudge || value >= 1.0) assert.ok(detected.length > 0, `${cell} ${value}: detected`);
      rows.push(`${value}: ${detected.length ? `detected ${[...new Set(detected)].join("+")}` : "not detected"}`);
    }
    t.diagnostic(`${cell} ${rows.join("; ")}`);
  });
}

test("N2: the passing oncoming body gives no model-labelled overrun in ON (OFF gives two)", { skip }, () => {
  const labels = interaction => {
    const { frames } = run("v1/n2-oncoming-nudge", interaction);
    return frames.flatMap(frame => frame.events ?? []).filter(event => event.type === "stalled_vehicle_overrun").map(event => event.onset);
  };
  assert.deepEqual(labels("off"), ["model", "model"], "OFF status quo (9b)");
  assert.deepEqual(labels("on"), [], "ON: the ego senses the intrusion and sidesteps or brakes, no overrun at all");
});

test("E3, L3 and S3: the override reaches 6.0 m/s2 on the scripted braking car only; OFF stays at 4.0", { skip }, () => {
  for (const [cell, id] of [["E3", "v1/e3-ego-hard-brake"], ["L3", "v1/l3-lead-hard-brake"], ["S3", "v1/s3-side-hard-brake"]]) {
    const { build, frames, endReason } = run(id, "on");
    const result = evaluateCellOn(cell, frames, { roles: build.roles, endReason, build });
    assert.equal(result.ok, true, result.failed.join(", "));
    assert.equal(result.six_mps2.reached, true, `${cell}: ${JSON.stringify(result.six_mps2)}`);
    assert.ok(Math.abs(result.six_mps2.applied - 6) < 0.01 && Math.abs(result.six_mps2.observed - 6) < 0.01, JSON.stringify(result.six_mps2));
    const braker = build.roles.braker;
    const peaks = Object.fromEntries(result.assertions.filter(item => item.name.startsWith("agent_")).map(item => [item.name.slice(6), item.observed.peak_decel_mps2]));
    for (const [id, peak] of Object.entries(peaks)) if (id !== braker) assert.ok(peak <= 4 + 1e-6, `${cell}: ${id} at ${peak} m/s2 is not the braking car`);
    const off = run(id, "off");
    const request = off.frames.map(frame => frame.applied_actions?.[braker]).filter(Boolean);
    assert.ok(Math.min(...request.map(row => row.acceleration_mps2)) > -4.0001, `${cell} OFF applies the 4.0 cap`);
  }
});

test("labelling of injected impacts (N5, P5): OFF labels them model, ON labels the contact and the overrun exogenous", { skip }, () => {
  const label = (id, interaction) => {
    const { frames } = run(id, interaction);
    const events = frames.flatMap(frame => (frame.events ?? []).map(event => ({ tick: frame.observation.tick, ...event })));
    return { contact: [...new Set(events.filter(event => event.type === "contact").map(event => event.onset ?? "none"))],
      overrun: events.filter(event => event.type === "stalled_vehicle_overrun").map(event => event.onset), collisions: modelCollisions(events).length };
  };
  assert.deepEqual(label("v1/n5-head-on", "off"), { contact: ["none"], overrun: ["model"], collisions: 2 }, "OFF: the status quo the OFF checks pin");
  assert.deepEqual(label("v1/p5-pedestrian-unavoidable", "off"), { contact: ["none"], overrun: ["model"], collisions: 2 });
  assert.deepEqual(label("v1/n5-head-on", "on"), { contact: ["exogenous"], overrun: ["exogenous"], collisions: 0 });
  assert.deepEqual(label("v1/p5-pedestrian-unavoidable", "on"), { contact: ["exogenous"], overrun: [], collisions: 0 }, "ON: the pedestrian case emits no overrun event, only the exogenous contact");
});

test("the checks fail when a bound is broken (tampered frames)", { skip }, () => {
  const { build, frames, endReason } = run("v1/e3-ego-hard-brake", "on");
  const check = mutate => {
    const copy = structuredClone(frames);
    mutate(copy);
    return evaluateCellOn("E3", copy, { roles: build.roles, endReason, build });
  };
  assert.equal(evaluateCellOn("E3", frames, { roles: build.roles, endReason, build }).ok, true);
  const tick = frame => frame.observation.tick;
  assert.ok(check(copy => { copy.find(frame => tick(frame) === 90).applied_actions.rear.acceleration_mps2 = -4.5; }).failed.includes("decel_within_capability"));
  assert.ok(check(copy => { copy.find(frame => tick(frame) === 85).applied_actions.rear.acceleration_mps2 = -4; }).failed.includes("jerk_within_trait"));
  assert.ok(check(copy => { copy.find(frame => tick(frame) === 100).events.push({ type: "contact", agent_ids: ["ego", "rear"], onset: "model" }); }).failed.includes("model_collisions_zero"));
  const shifted = check(copy => {
    // move the perceived event one tick earlier (frame 82): the delay is then 2 ticks, shorter than the trait's 3
    const from = copy.find(frame => frame.events.some(event => event.type === "interaction_perceived"));
    const [event] = from.events.splice(from.events.findIndex(item => item.type === "interaction_perceived"), 1);
    event.tick = 82;
    copy.find(frame => tick(frame) === 82).events.push(event);
  });
  assert.ok(shifted.failed.includes("follower_reaction_delay"), shifted.failed.join(","));
  assert.ok(check(copy => { copy.find(frame => tick(frame) === 100).events.push({ type: "interaction_intrusion", agent_id: "rear", other_id: "ego" }); }).failed.includes("no_false_intrusion"));
  assert.ok(check(copy => { for (const frame of copy) if (frame.applied_actions?.ego) frame.applied_actions.ego.acceleration_mps2 = Math.max(frame.applied_actions.ego.acceleration_mps2, -4); }).failed.includes("override_reaches_6_0"));
});

test("K3 checks fail when a 0.3 m nudge is detected, or a 1.0 m nudge is not", { skip }, async () => {
  const { make } = await import("../../port/suite/v1/scenarios/e2-ego-nudge.mjs");
  const exec = value => {
    const build = buildCell(make(value), SEED, { interaction: "on" });
    const episode = new Episode({ build, backend: "cpp" });
    const policy = createPlanner({ build });
    let result = episode.reset();
    while (!episode.ended) result = episode.step(policy.act(result.obs));
    return { build, frames: episode.frames(), endReason: episode.endReason };
  };
  const low = exec(0.3);
  const forged = structuredClone(low.frames);
  forged.find(frame => frame.observation.tick === 8).events.push({ type: "interaction_intrusion", tick: 8, agent_id: "adj", other_id: "ego" });
  assert.ok(evaluateCellOn("E2", forged, { roles: low.build.roles, endReason: low.endReason, build: low.build }).failed.includes("adj_no_detection_below_threshold"));
  const high = exec(1.0);
  const muted = structuredClone(high.frames);
  for (const frame of muted) frame.events = frame.events.filter(event => event.type !== "interaction_intrusion");
  assert.ok(evaluateCellOn("E2", muted, { roles: high.build.roles, endReason: high.endReason, build: high.build }).failed.length > 0, "a 1.0 m nudge that is not detected fails");
});

test("determinism: the ON frames hash is the same across two runs, and differs from OFF", { skip }, () => {
  const one = run("v1/e3-ego-hard-brake", "on"), two = run("v1/e3-ego-hard-brake", "on"), off = run("v1/e3-ego-hard-brake", "off");
  assert.equal(one.episode.record().frames_sha256, two.episode.record().frames_sha256);
  assert.notEqual(one.episode.record().frames_sha256, off.episode.record().frames_sha256);
});

test("runBenchV1 with interaction on: the 35 templates run and the 25 cells pass on one seed, the report says ON", { skip }, async () => {
  const { records, report } = await runBenchV1({ split: "dev", planner: "B-EVENT", interaction: "on", seeds: [SEED], engine: ENGINE });
  assert.equal(records.length, 35, "the ten v0 templates run ON too, one dev seed here, with no cell check");
  assert.equal(report.suite.interaction, "on");
  assert.equal(report.cells.checked, 25);
  assert.equal(report.cells.passed, 25, JSON.stringify(report.cells.failed));
  assert.deepEqual(report.cells.six_mps2_reached, { E3: true, L3: true, S3: true });
  assert.ok(records.every(record => record.benchmark.interaction === "on"));
  assert.ok(records.filter(record => record.benchmark.cell).every(record => record.benchmark.cell_check.group === "ON"));
  const v0 = await runBenchV1({ split: "dev", planner: "B-EVENT", interaction: "on", scenarioIds: ["narrow-road/meeting"], seeds: [SEED], engine: ENGINE });
  assert.equal(v0.records[0].benchmark.interaction, "on");
  assert.equal(v0.records[0].benchmark.cell_check, null, "a v0 template has no cell check");
  // OFF still gives the OFF checks, unchanged
  const off = await runBenchV1({ split: "dev", planner: "B-EVENT", scenarioIds: ["v1/e3-ego-hard-brake"], seeds: [SEED], engine: ENGINE });
  assert.equal(off.records[0].benchmark.cell_check.group, "OFF");
  assert.deepEqual(off.report.cells.six_mps2_reached, { E3: false });
  assert.ok(typeof evaluateCell === "function");
});
