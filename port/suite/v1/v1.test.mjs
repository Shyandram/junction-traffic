// Targeted tests for the v1 suite (G32 v0.3 Tasks 9a, 9b and 10a): the registry, the B-EVENT script, and, when JUNCTION_CORE_CLI names a built
// junction_core_cli, a v1 Episode on the C++ backend that resets, steps and ends deterministically with matching frame hashes, the OFF checks
// of two cells, and v0 templates that give the same frames through the v1 build path as through the v0 one.
import assert from "node:assert/strict";
import test from "node:test";

import { evaluateCell } from "../../../research/g32/v1-checks.mjs";
import { runBenchV1 } from "../../bench-v1.mjs";
import { Episode } from "../../episode.mjs";
import { createPlanner } from "../../planners/event.mjs";
import { SUITE_VERSION as V0_VERSION, TEMPLATES as V0_TEMPLATES, buildScenario as buildV0 } from "../index.mjs";
import { buildCell } from "./matrix.mjs";
import { MATRIX_TEMPLATES, SUITE_VERSION, TEMPLATES, buildScenario, listScenarios } from "./index.mjs";

const CLI = process.env.JUNCTION_CORE_CLI;
const skip = CLI ? false : "JUNCTION_CORE_CLI is not set";
const ENGINE = { source_sha256: "a".repeat(64), native_core_sha256: null, git_commit: null, git_dirty: null };
const A_CELLS = ["E3", "E4", "E5", "E6", "L1", "L3", "L4", "L5", "L6", "S3", "S4", "S5", "S6", "R4", "R5", "N5", "P5", "P7"];
const B_CELLS = ["E1", "E2", "L2", "N2", "R2", "S1", "S2"];
const LATERAL_ONLY = { version: "g32-v1", reaction: false, jerk: false, intrusion: false, sidestep: false, lateral: true };

test("registry: ten v0 templates then the 25 matrix cells (18 A, 7 B), version 1.0.0", () => {
  assert.equal(SUITE_VERSION, "1.0.0");
  assert.equal(V0_VERSION, "0.1.0", "the v0 suite keeps its own version");
  const ids = listScenarios().map(row => row.id);
  assert.equal(ids.length, 35);
  assert.equal(new Set(ids).size, 35);
  assert.deepEqual(ids.slice(0, 10), [...V0_TEMPLATES.keys()]);
  assert.deepEqual(MATRIX_TEMPLATES.map(template => template.cell).sort(), [...A_CELLS, ...B_CELLS].sort());
  for (const template of MATRIX_TEMPLATES) {
    assert.match(template.id, /^v1\/[a-z0-9-]+$/);
    assert.deepEqual(template.backends, ["cpp"]);
    for (const [key, entry] of Object.entries(template.provenance)) {
      assert.ok(Object.hasOwn(entry, "source") || Object.hasOwn(entry, "assumed"), `${template.id} ${key} cites neither a source nor an assumption`);
    }
  }
});

test("builds: deterministic, seed-independent for the cells, v0 builds untouched", () => {
  for (const template of MATRIX_TEMPLATES) {
    const first = buildScenario(template.id, 1);
    assert.equal(buildScenario(template.id, 1).scenarioSha256, first.scenarioSha256, template.id);
    assert.equal(buildScenario(template.id, 7).scenarioSha256, first.scenarioSha256, `${template.id}: the cell does not depend on the seed`);
    assert.equal(first.ego.id, "ego");
    assert.equal(first.scenario.manifest.closed_loop.behaviour_legacy, "off");
    if (["E1", "E2", "L2", "S1", "S2", "R2"].includes(template.cell)) {
      assert.deepEqual(first.scenario.manifest.closed_loop.interaction, LATERAL_ONLY, `${template.id}: only the lateral switch is on`);
      assert.equal(template.interaction, "lateral");
    } else assert.ok(!Object.hasOwn(first.scenario.manifest.closed_loop, "interaction"), `${template.id}: the switch is absent (OFF group)`);
  }
  for (const id of V0_TEMPLATES.keys()) assert.equal(buildScenario(id, 3).scenarioSha256, buildV0(id, 3).scenarioSha256, id);
});

test("ego cells of the B group script lateral_target_m through B-EVENT", () => {
  const e2 = buildScenario("v1/e2-ego-nudge", 1), e1 = buildScenario("v1/e1-ego-cut-in", 1);
  assert.deepEqual(e2.eventScript, [{ from_tick: 5, to_tick: 54, action: { lateral_target_m: 1 } }]);
  assert.deepEqual(e1.eventScript, [{ from_tick: 15, to_tick: null, action: { lateral_target_m: -3.5 } }]);
  assert.ok(buildScenario("v1/l2-lead-nudge", 1).schedule.get(5).lateral_targets, "a non-ego nudge is boundary input");
  assert.ok(buildScenario("v1/n2-oncoming-nudge", 1).schedule.get(100).physics.moving, "N2 is a scripted pose stream");
});

test("B-EVENT plays the ego's script in world ticks and leaves the rest to the rule layer", () => {
  const build = { ego: { entryTick: 1 }, eventScript: [{ from_tick: 3, to_tick: 4, action: { acceleration_mps2: -6 } }, { from_tick: 6, to_tick: null, action: { target_speed_mps: 25 } }] };
  const policy = createPlanner({ build });
  const obs = { ego: { id: "ego" } };
  // call n is the action for world tick entryTick + n
  const speed = { target_speed_mps: 25 }, brake = { acceleration_mps2: -6 };
  assert.deepEqual([2, 3, 4, 5, 6, 7, 8, 9].map(() => policy.act(obs)), [null, brake, brake, null, speed, speed, speed, speed]);
  assert.equal(createPlanner({ build: { ego: { entryTick: 1 } } }).act(obs), null, "no script, B-RULE");
});

function runEpisode(id, planner = true) {
  const build = buildScenario(id, 1);
  const episode = new Episode({ build, backend: "cpp" });
  const policy = createPlanner({ build });
  let result = episode.reset();
  assert.equal(result.tick, 0);
  const results = [];
  while (!episode.ended) results.push(result = episode.step(planner ? policy.act(result.obs) : null));
  const record = episode.record();
  return { episode, results, record, last: results.at(-1) };
}

for (const [id, endReason, worldTick] of [["v1/e3-ego-hard-brake", "time_limit", 300], ["v1/r5-rear-ended", "ego_collision", 53]]) {
  test(`${id}: the C++ v1 Episode resets, steps and ends deterministically`, { skip }, () => {
    const one = runEpisode(id), two = runEpisode(id);
    assert.equal(one.last.end_reason, endReason);
    assert.equal(one.episode.worldTick, worldTick);
    assert.equal(one.episode.ended, true);
    assert.equal(one.record.frames_sha256, two.record.frames_sha256, "frame hashes match across runs");
    assert.equal(one.record.actions_sha256, two.record.actions_sha256);
    assert.equal(one.record.scenario_sha256, buildScenario(id, 1).scenarioSha256);
    assert.match(one.record.frames_sha256, /^[0-9a-f]{64}$/);
    assert.equal(one.record.actions.length, one.episode.frames().length);
    assert.throws(() => one.episode.step(null), error => error.code === "episode_ended");
  });
}

test("OFF checks and the v1 panel on two cells; E3 asks 6.0 m/s2 and gets the 4.0 cap", { skip }, async () => {
  const { records, report } = await runBenchV1({ split: "dev", planner: "B-EVENT", scenarioIds: ["v1/e3-ego-hard-brake", "v1/r5-rear-ended"], seeds: [1], engine: ENGINE });
  assert.equal(records.length, 2);
  assert.equal(report.schema, "junction-bench-report-v2");
  assert.equal(report.suite.version, "1.0.0");
  assert.equal(report.cells.checked, 2);
  assert.equal(report.cells.passed, 2, JSON.stringify(report.cells.rows));
  assert.deepEqual(report.cells.six_mps2_reached, { E3: false });
  assert.ok(!Object.hasOwn(report, "score"));
  const [e3, r5] = report.templates;
  assert.equal(e3.metrics.collisions.mean, 0);
  assert.equal(e3.metrics.emergency_brake_count.mean, 0, "the 4.0 cap keeps the ego under the 6 m/s2 emergency threshold");
  assert.equal(r5.metrics.collisions.mean, 1);
  assert.equal(r5.metrics.at_fault_collisions.mean, 0, "rear-ended ego: ACTIVE_REAR, no fault");
  assert.equal(r5.collision_incidents[0].type, "ACTIVE_REAR");
});

test("a v0 template gives the same frames through the v1 build path as through the v0 one", { skip }, () => {
  const id = "narrow-road/meeting";
  const hash = options => {
    const episode = new Episode({ ...options, backend: "cpp" });
    let result = episode.reset();
    while (!episode.ended) result = episode.step(null);
    return episode.record().frames_sha256;
  };
  assert.equal(hash({ build: buildScenario(id, 2) }), hash({ build: buildV0(id, 2) }));
  assert.ok(TEMPLATES.has(id));
});

// The seven B cells: lateral command (or scripted pose for N2) produces the expected pose, the neighbours see the swept body, and the
// lateral-only status quo is recorded (research/g32/v1-checks.mjs lateralCell). Variants: the plan's offsets and gap times.
test("the seven B cells pass their pose and status-quo checks", { skip }, async () => {
  const ids = MATRIX_TEMPLATES.filter(template => B_CELLS.includes(template.cell)).map(template => template.id);
  assert.equal(ids.length, 7);
  const { records, report } = await runBenchV1({ split: "dev", planner: "B-EVENT", scenarioIds: ids, seeds: [1], engine: ENGINE });
  assert.equal(report.cells.checked, 7);
  assert.equal(report.cells.passed, 7, JSON.stringify(report.cells.rows));
  for (const record of records) {
    assert.equal(record.status, "done", record.error);
    assert.equal(record.benchmark.cell_check.group, record.benchmark.cell === "N2" ? "OFF" : "LATERAL");
    assert.equal(record.benchmark.interaction, record.benchmark.cell === "N2" ? "off" : "lateral");
    assert.equal(record.benchmark.end_reason, "time_limit");
  }
  const measure = cell => records.find(record => record.benchmark.cell === cell).benchmark.cell_check.assertions.find(item => item.name === "lateral_measure").observed;
  for (const cell of ["E2", "L2", "S2", "R2"]) {
    const m = measure(cell);
    assert.ok(Math.abs(m.peak_offset_m - 1) < 0.02, `${cell} reaches 1.0 m: ${m.peak_offset_m}`);
    assert.ok(m.peak_rate_mps <= 1.0, `${cell} lateral speed ${m.peak_rate_mps}`);
    assert.ok(Math.abs(m.final_offset_m) < 0.05, `${cell} returns`);
  }
  for (const cell of ["E1", "S1"]) assert.ok(Math.abs(Math.abs(measure(cell).final_offset_m) - 3.5) < 0.05, `${cell} holds the other lane`);
  assert.ok(Math.abs(measure("N2").peak_offset_m - 1) < 0.02, "the oncoming body drifts 1.0 m");
});

test("B cell variants: 0.3 and 0.5 m nudges are not seen by the neighbours, cut-in gaps 0.6 to 1.5 s have no contact", { skip }, () => {
  const modules = { E2: "e2-ego-nudge", L2: "l2-lead-nudge", S2: "s2-side-nudge", R2: "r2-rear-nudge", N2: "n2-oncoming-nudge" };
  const run = async (cell, template) => {
    const build = buildCell(template, 1);
    const episode = new Episode({ build, backend: "cpp" });
    const policy = createPlanner({ build });
    let result = episode.reset();
    while (!episode.ended) result = episode.step(policy.act(result.obs));
    const frames = episode.frames();
    episode.close();
    return evaluateCell(cell, frames, { roles: build.roles, endReason: episode.endReason, params: build.params });
  };
  return (async () => {
    for (const [cell, file] of Object.entries(modules)) {
      const { make } = await import(`./scenarios/${file}.mjs`);
      for (const offset of [0.3, 0.5]) {
        const result = await run(cell, make(offset));
        assert.ok(result.ok, `${cell} ${offset}: ${result.failed.join(",")}`);
        assert.ok(result.assertions.some(item => /no_reaction_below_crossing/.test(item.name) && item.ok), `${cell} ${offset} has the sub-threshold check`);
      }
    }
    for (const [cell, file] of [["E1", "e1-ego-cut-in"], ["S1", "s1-side-cut-in"]]) {
      const { make } = await import(`./scenarios/${file}.mjs`);
      for (const gap of [0.6, 1.0, 1.5]) {
        const result = await run(cell, make(gap));
        assert.ok(result.ok, `${cell} ${gap} s: ${result.failed.join(",")}`);
        assert.equal(result.summary.contacts.length, 0);
      }
    }
  })();
});

test("a lateral cell replays: frames and actions hashes equal across two runs", { skip }, () => {
  const one = runEpisode("v1/e2-ego-nudge"), two = runEpisode("v1/e2-ego-nudge");
  assert.equal(one.record.frames_sha256, two.record.frames_sha256);
  assert.equal(one.record.actions_sha256, two.record.actions_sha256);
  assert.ok(one.record.actions.some(line => line.proposals.some(proposal => proposal.lateral_target_m === 1)), "the ego's lateral action is in the record");
  assert.equal(one.last.applied.requested_lateral_offset_m, null);
});
