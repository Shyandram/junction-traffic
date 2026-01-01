import assert from "node:assert/strict";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import { validateResult } from "../studio/lab/result.mjs";
import { BENCH_SPLIT_DEFAULT_SEEDS, PLANNERS, runBench, seedsFor } from "./bench.mjs";
import { Episode } from "./episode.mjs";
import { CAP_FRACTION } from "./planners/cap.mjs";
import { BENCH_REPORT_SCHEMA, buildBenchReport } from "./report.mjs";
import { buildScenario, listScenarios } from "./suite/index.mjs";

const IDS = listScenarios().map(row => row.id);
// A fixed engine so the tests need no fingerprint of the tree.
const ENGINE = { source_sha256: "a".repeat(64), native_core_sha256: null, git_commit: null, git_dirty: null };
const TIMING_KEYS = ["started_at", "ended_at", "wall_s"];
const stripTiming = record => Object.fromEntries(Object.entries(record).filter(([key]) => !TIMING_KEYS.includes(key)));

test("report on 2 templates × 3 seeds", async () => {
  const scenarioIds = ["unsignalized/taiwan-outage", "two-stage-left/cross-traffic"];
  const { records, report } = await runBench({ split: "dev", planner: "B-RULE", scenarioIds, seeds: [1, 2, 3], engine: ENGINE });
  assert.equal(records.length, 6);
  for (const record of records) {
    assert.deepEqual(validateResult(record), [], record.run_id);
    const { benchmark } = record;
    for (const key of ["suite_version", "split", "scenario_id", "seed", "action_level", "protocol_version", "planner", "metrics",
      "hashes", "splits_sha256"]) assert.ok(Object.hasOwn(benchmark, key), key);
    assert.deepEqual(Object.keys(benchmark.planner).sort(), ["name", "sha256", "version"]);
    assert.match(benchmark.planner.sha256, /^[0-9a-f]{64}$/);
    for (const key of ["scenario_sha256", "actions_sha256", "frames_sha256"]) assert.match(benchmark.hashes[key], /^[0-9a-f]{64}$/);
    assert.equal(benchmark.metrics.length, 14);
    // The top-level metrics are the finite part of the panel (junction-result-v1 needs finite values).
    assert.deepEqual(record.metrics.map(metric => metric.name),
      benchmark.metrics.filter(metric => Number.isFinite(metric.value)).map(metric => metric.name));
  }
  assert.equal(report.schema, BENCH_REPORT_SCHEMA);
  assert.equal(report.templates.length, 2);
  for (const template of report.templates) {
    assert.deepEqual(template.seeds, [1, 2, 3]);
    for (const [name, summary] of Object.entries(template.metrics)) {
      const varies = summary.n >= 2 && summary.min !== summary.max;
      assert.equal(summary.ci95 !== null, varies, `${template.scenario_id} ${name}`);
      // Final review ruling: vehicles unfinished in both runs name the reason before equal values do (their delay is unknown).
      const expected = summary.unfinished_both > 0 ? "truncated" : "equal_across_seeds";
      if (!varies && summary.n >= 2) assert.equal(summary.ci_absent_reason, expected, `${template.scenario_id} ${name}`);
    }
  }
  const outage = report.templates.find(template => template.scenario_id === "unsignalized/taiwan-outage");
  assert.ok(outage.metrics.travel_time_s.ci95, "travel time varies with the seed on taiwan-outage");
  assert.equal(outage.metrics.lane_change_requested.ci95, null);
  assert.equal(outage.metrics.ttc_min_s.n, 0);
  assert.equal(report.calibration.find(row => row.name === "travel_time_s").blocking_goal, "G4");
  assert.equal(report.calibration.find(row => row.name === "at_fault_collisions").calibration, "structural_na");
  assert.equal(report.nfs.value, null);
  assert.equal(report.test_split_used, false);
  assert.deepEqual(report.warnings, []);
});

test("mixed source hashes warn", async () => {
  const { records } = await runBench({ split: "dev", planner: "B-RULE", scenarioIds: [IDS[4]], seeds: [1, 2], engine: ENGINE });
  const changed = structuredClone(records);
  changed[1].provenance.source_sha256 = "b".repeat(64);
  const report = buildBenchReport(changed);
  assert.ok(report.warnings.some(text => /code versions/.test(text)), report.warnings.join("\n"));
  assert.equal(report.version_axes.code.length, 2);
  // An interval over two code versions estimates no single model's variance (studio/lab/stats.mjs summarizePoint, ruling R16).
  for (const summary of Object.values(report.templates[0].metrics)) assert.equal(summary.ci95, null);
  const suite = structuredClone(records);
  suite[0].benchmark.suite_version = "0.0.9";
  assert.ok(buildBenchReport(suite).warnings.some(text => /suite_version/.test(text)));
  assert.deepEqual(buildBenchReport(records).warnings, []);
});

test("failed episode is listed, not dropped", async () => {
  // A planner that throws on its fifth call at seed 2 only.
  const planner = { name: "B-THROW", version: "0.0.0", sha256: "c".repeat(64), create: ({ seed }) => {
    let calls = 0;
    return { act() {
      calls += 1;
      if (seed === 2 && calls === 5) throw new Error("planner failure on purpose");
      return null;
    } };
  } };
  const { records, report } = await runBench({ split: "dev", planner, scenarioIds: [IDS[4]], seeds: [1, 2, 3], engine: ENGINE });
  assert.equal(records.length, 3);
  const failed = records.find(record => record.seed === 2);
  assert.equal(failed.status, "failed");
  assert.match(failed.error, /planner failure on purpose/);
  assert.deepEqual(validateResult(failed), []);
  assert.deepEqual(report.failures.map(row => [row.scenario_id, row.seed]), [[IDS[4], 2]]);
  assert.match(report.failures[0].error, /planner failure on purpose/);
  assert.equal(report.templates[0].n_records, 3);
  assert.equal(report.templates[0].n_failed, 1);
});

test("B-CAP never exceeds 0.8 × cruise in applied", () => {
  assert.equal(CAP_FRACTION, 0.8);
  let laneChangeRequests = 0;
  for (const id of IDS) {
    // freeway/exit-queued at dev seed 11 has a leader slower than the cap within 30 m (probed), so the lane-change rule fires.
    for (const seed of id === "freeway/exit-queued" ? [1, 2, 3, 11] : [1]) {
      const planner = PLANNERS["B-CAP"].create();
      const episode = new Episode({ scenarioId: id, seed });
      let result = episode.reset();
      while (!episode.ended) {
        const { obs } = result;
        const action = planner.act(obs);
        result = episode.step(action);
        const cap = CAP_FRACTION * obs.route.cruise_speed_mps;
        assert.ok(result.applied.requested_speed_cap_mps !== null, `${id}@${seed} tick ${result.tick}: no cap applied`);
        assert.ok(result.applied.requested_speed_cap_mps <= cap, `${id}@${seed} tick ${result.tick}: ` +
          `${result.applied.requested_speed_cap_mps} > ${cap}`);
        if (action.lane_change_zone_id) laneChangeRequests += 1;
      }
    }
  }
  assert.ok(laneChangeRequests > 0, "B-CAP asked for a lane change somewhere (freeway/exit-queued)");
});

test("B-CV leaves the start on every template and holds one cap (seed 1)", () => {
  const modes = new Map();
  for (const id of IDS) {
    const planner = PLANNERS["B-CV"].create();
    const episode = new Episode({ scenarioId: id, seed: 1 });
    let result = episode.reset();
    const start = result.obs.ego;
    const expected = start.speed_mps > 0 ? start.speed_mps : result.obs.route.cruise_speed_mps;
    let progress = 0;
    while (!episode.ended) {
      result = episode.step(planner.act(result.obs));
      progress += result.reward_terms.progress_m;
      assert.equal(result.applied.requested_speed_cap_mps, expected, `${id} tick ${result.tick}`);
    }
    assert.ok(expected > 0, id);
    assert.ok(progress > 1, `${id}: B-CV progress ${progress} m`);
    assert.equal(planner.mode, start.speed_mps > 0 ? "first_speed" : "cruise_at_rest", id);
    modes.set(id, planner.mode);
  }
  // Four templates enter the ego at rest (probed at seed 1).
  assert.deepEqual(IDS.filter(id => modes.get(id) === "cruise_at_rest"), ["arterial-filtering/mixed-queued",
    "arterial-filtering/straight-street", "two-stage-left/cross-traffic", "weather/crosswalk-fog"]);
});

test("the report carries the B-CV mode and the follower comparison per template", async () => {
  const { records, report } = await runBench({ split: "dev", planner: "B-CV", scenarioIds: ["arterial-filtering/straight-street",
    "unsignalized/taiwan-outage"], seeds: [1, 2], engine: ENGINE });
  assert.deepEqual(records.map(record => record.benchmark.planner_mode), ["cruise_at_rest", "cruise_at_rest", "first_speed",
    "first_speed"]);
  assert.deepEqual(report.templates.map(row => row.planner_modes), [{ cruise_at_rest: 2 }, { first_speed: 2 }]);
  for (const row of report.templates) {
    const delay = row.metrics.follower_delay_veh_s;
    const details = records.filter(record => record.benchmark.scenario_id === row.scenario_id)
      .map(record => record.benchmark.metrics.find(metric => metric.name === "follower_delay_veh_s").detail);
    assert.deepEqual(delay.followers_compared, details.map(detail => detail.counted));
    assert.equal(delay.truncated, details.some(detail => detail.truncated));
    assert.deepEqual(delay.truncated_seeds, [1, 2].filter((seed, index) => details[index].truncated));
  }
});

test("a censored follower comparison withholds the interval in the report", async () => {
  // freeway/exit-queued, B-CV, dev seeds 1 and 4 (probed): seed 4 leaves one follower unfinished at the run-out cap.
  const { report } = await runBench({ split: "dev", planner: "B-CV", scenarioIds: ["freeway/exit-queued"], seeds: [1, 4],
    engine: ENGINE });
  const delay = report.templates[0].metrics.follower_delay_veh_s;
  assert.equal(delay.n, 2);
  assert.notEqual(delay.min, delay.max);
  assert.equal(delay.ci95, null);
  assert.equal(delay.ci_absent_reason, "censored");
  assert.deepEqual(delay.censored_seeds, [4]);
  assert.ok(delay.censored_n >= 1 && delay.censored_lower_bound_veh_s > 0);
  assert.equal(delay.truncated, true);
  assert.deepEqual(delay.truncated_seeds, [4]);
  assert.equal(delay.followers_compared.length, 2);
  assert.ok(report.notes.some(text => /ego_blocked/.test(text)));
});

test("vehicles unfinished in both runs withhold the follower-delay interval", async () => {
  // Final review fix 3 (ruling: unfinished_both > 0 withholds the CI, ci_absent_reason "truncated"). Two records with
  // differing delays and no censored vehicle; one seed has a follower that finished in neither run (held at a one-shot red).
  const { records } = await runBench({ split: "dev", planner: "B-RULE", scenarioIds: [IDS[3]], seeds: [1, 2], engine: ENGINE });
  const changed = structuredClone(records);
  changed.forEach((record, index) => {
    const delay = record.benchmark.metrics.find(metric => metric.name === "follower_delay_veh_s");
    delay.value = index + 1;
    delay.detail = { ...delay.detail, censored_n: 0, censored_lower_bound_veh_s: 0, unfinished_both: index === 1 ? 2 : 0,
      truncated: index === 1 };
  });
  const delay = buildBenchReport(changed).templates[0].metrics.follower_delay_veh_s;
  assert.equal(delay.n, 2);
  assert.equal(delay.ci95, null);
  assert.equal(delay.ci_absent_reason, "truncated");
  assert.equal(delay.unfinished_both, 2);
  assert.deepEqual(delay.unfinished_both_seeds, [2]);
  // Without the unfinished vehicles the same values get an interval.
  changed[1].benchmark.metrics.find(metric => metric.name === "follower_delay_veh_s").detail.unfinished_both = 0;
  assert.ok(buildBenchReport(changed).templates[0].metrics.follower_delay_veh_s.ci95);
});

test("travel time over finishers only withholds its interval and says it is conditional", async () => {
  // Final review fix 5: travel_time_s is null on a non-exit, so an interval over the finishers alone is survivor-biased.
  const { records } = await runBench({ split: "dev", planner: "B-RULE", scenarioIds: [IDS[3]], seeds: [1, 2, 3], engine: ENGINE });
  const all = buildBenchReport(records).templates[0].metrics.travel_time_s;
  assert.ok(all.ci95, "travel time varies with the seed on this template");
  assert.equal(all.conditional_on, "goal_reached");
  const changed = structuredClone(records);
  changed[2].benchmark.metrics.find(metric => metric.name === "travel_time_s").value = null;
  const report = buildBenchReport(changed);
  const travel = report.templates[0].metrics.travel_time_s;
  assert.equal(travel.n, 2);
  assert.equal(travel.n_null, 1);
  assert.equal(travel.ci95, null);
  assert.equal(travel.ci_absent_reason, "timeouts");
  assert.equal(travel.conditional_on, "goal_reached");
  assert.ok(report.notes.some(text => /travel_time_s/.test(text) && /goal_reached/.test(text)));
});

test("a throw at any bench step becomes a failed record and the report is still written", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-"));
  try {
    const boom = label => () => { throw new Error(`injected ${label}`); };
    const cases = {
      buildScenario: { buildScenario: (id, seed) => (seed === 2 ? boom("buildScenario")() : buildScenario(id, seed)) },
      createEpisode: { createEpisode: (build, role) => (role === "planner" && build.subSeeds.master === 2 ?
        boom("createEpisode")() : new Episode({ build })) },
      runOut: { runOut: (build, actions) => (build.subSeeds.master === 2 ? boom("runOut")() : Episode.runOut(build, actions)) },
      computeL0Metrics: { computeL0Metrics: boom("computeL0Metrics") },
    };
    for (const [label, steps] of Object.entries(cases)) {
      const out = join(dir, label);
      const { records, report } = await runBench({ split: "dev", planner: "B-CAP", scenarioIds: [IDS[4]], seeds: [1, 2, 3],
        engine: ENGINE, out, steps });
      assert.equal(records.length, 3, label);
      const failed = records.filter(record => record.status === "failed");
      assert.ok(failed.length >= 1, label);
      for (const record of failed) {
        assert.match(record.error, new RegExp(`injected ${label}`), label);
        assert.deepEqual(validateResult(record), [], label);
        assert.equal(record.benchmark.metrics.length, 14);
      }
      assert.deepEqual(report.failures.map(row => row.seed), failed.map(record => record.seed), label);
      assert.deepEqual(JSON.parse(readFileSync(join(out, "report.json"), "utf8")).failures, report.failures, label);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("a reference run that fails is listed in reference_failures", async () => {
  const steps = { createEpisode: (build, role) => {
    if (role === "reference" && build.subSeeds.master === 2) throw new Error("injected reference failure");
    return new Episode({ build });
  } };
  const { records, report } = await runBench({ split: "dev", planner: "B-CAP", scenarioIds: [IDS[4]], seeds: [1, 2],
    engine: ENGINE, steps });
  const second = records.find(record => record.seed === 2);
  assert.equal(second.status, "done");
  assert.match(second.benchmark.reference_error, /injected reference failure/);
  assert.equal(second.benchmark.metrics.find(metric => metric.name === "follower_delay_veh_s").value, null);
  assert.deepEqual(report.reference_failures.map(row => row.seed), [2]);
  assert.ok(report.warnings.some(text => /reference episode/.test(text)));
});

test("the bench is reproducible apart from its timing fields", async () => {
  const options = { split: "dev", planner: "B-CAP", scenarioIds: [IDS[9]], seeds: [1, 2], engine: ENGINE };
  const [first, second] = [await runBench(options), await runBench(options)];
  assert.equal(first.report.content_sha256, second.report.content_sha256);
  assert.match(first.report.content_sha256, /^[0-9a-f]{64}$/);
  assert.deepEqual(first.records.map(stripTiming), second.records.map(stripTiming));
});

test("seeds default to dev and test needs the split named", () => {
  assert.deepEqual(seedsFor("dev"), Array.from({ length: BENCH_SPLIT_DEFAULT_SEEDS.dev }, (_, index) => 1 + index));
  assert.deepEqual(seedsFor("test"), Array.from({ length: 20 }, (_, index) => 1000001 + index));
  assert.deepEqual(seedsFor("dev", 3), [1, 2, 3]);
  assert.throws(() => seedsFor("test", 21), /test/);
  assert.throws(() => seedsFor("train"), /split/);
});

test("test seeds are recorded in the report", async () => {
  const { records, report } = await runBench({ split: "test", planner: "B-RULE", scenarioIds: [IDS[4]], seeds: seedsFor("test", 1),
    engine: ENGINE });
  assert.equal(records[0].benchmark.split, "test");
  assert.equal(report.test_split_used, true);
  assert.deepEqual(report.splits.map(row => row.split), ["test"]);
});

test("an unwritable output directory is a record error, not a crash", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-"));
  try {
    const file = join(dir, "not-a-directory");
    writeFileSync(file, "");
    const { records, report } = await runBench({ split: "dev", planner: "B-RULE", scenarioIds: [IDS[4]], seeds: [1],
      engine: ENGINE, out: join(file, "out") });
    assert.equal(records.length, 1);
    assert.equal(report.record_errors.length, 1);
    assert.match(report.record_errors[0].message, /may be partial/);
    assert.ok(report.warnings.some(text => /record/.test(text)));
    assert.match(report.report_error, /report\.json/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("written records and actions round-trip", async () => {
  const dir = mkdtempSync(join(tmpdir(), "bench-"));
  try {
    const { records, report } = await runBench({ split: "dev", planner: "B-CV", scenarioIds: [IDS[4]], seeds: [1], engine: ENGINE,
      out: dir });
    const [record] = records;
    const written = JSON.parse(readFileSync(join(dir, "episodes", IDS[4], "seed-1", "result.json"), "utf8"));
    assert.deepEqual(written, record);
    const actions = readFileSync(join(dir, "episodes", IDS[4], "seed-1", "actions.jsonl"), "utf8").trim().split("\n").map(JSON.parse);
    assert.equal(Episode.replay(IDS[4], 1, actions, { scenarioSha256: record.benchmark.hashes.scenario_sha256 }),
      record.benchmark.hashes.frames_sha256);
    assert.equal(record.outputs[0].sha256, record.benchmark.hashes.actions_sha256);
    assert.deepEqual(JSON.parse(readFileSync(join(dir, "report.json"), "utf8")), report);
    assert.deepEqual(report.record_errors, []);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
