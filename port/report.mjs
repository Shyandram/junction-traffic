// junction-bench-report-v1 (spec §6.6): the suite report over junction-result-v1 episode records that carry a `benchmark`
// block (port/bench.mjs). An L0 metric panel per template, never a ranking or a single score (spec §5.5, §6.3(c)). Pure and
// deterministic: groups and seeds are sorted, and wall-clock time sits only under `timing`, which content_sha256 leaves out.
import { createHash } from "node:crypto";

import { canonicalJson } from "../studio/lab/provenance.mjs";
import { distinctVersions, summarize } from "../studio/lab/stats.mjs";
import { METRIC_DEFINITIONS } from "./metrics/l0.mjs";
import { METRIC_DEFINITIONS as V1_METRIC_DEFINITIONS } from "./metrics/v1.mjs";
import { listScenarios } from "./suite/index.mjs";
import { INTERACTION_SWITCH, SUITE_VERSION as V1_SUITE_VERSION, listScenarios as listV1Scenarios } from "./suite/v1/index.mjs";

export const BENCH_REPORT_SCHEMA = "junction-bench-report-v1";
// Spec §5.7 / plan Global Constraints: truncated outcomes. They are samples (ledger, Task 3 ruling: a non-exit is an
// outcome) and are listed apart from failures.
const TIMEOUT_REASONS = new Set(["time_limit", "ego_blocked", "scenario_ended"]);
const SCENARIO_ORDER = new Map(listScenarios().map(({ id }, index) => [id, index]));
const byCodeUnit = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const sha256Hex = text => createHash("sha256").update(text).digest("hex");
const distinct = values => [...new Set(values.map(value => JSON.stringify(value ?? null)))].map(text => JSON.parse(text));

function scenarioCompare(a, b) {
  const ia = SCENARIO_ORDER.get(a) ?? Infinity, ib = SCENARIO_ORDER.get(b) ?? Infinity;
  return ia - ib || byCodeUnit(a, b);
}

// Version axes that must agree across one table (plan Global Constraints): a warning names every axis with more than one value.
// `perTemplateSuite` (suite-v2, port/benchmark): the suite version is a property of the template (35 v1, 3 freeway, 2 long-freeway templates each keep their suite's version), so
// a report over several suites spans several values by design and does not warn; a template whose own records span two versions is still a mixed run.
function versionWarnings(records, axes, { perTemplateSuite = false } = {}) {
  const warnings = [];
  if (axes.code.length > 1) {
    warnings.push(`records span ${axes.code.length} code versions (source_sha256 + native_core_sha256); intervals are ` +
      "withheld because they would mix models (studio/lab/stats.mjs summarizePoint, ruling R16)");
  }
  const versionsOfTemplate = new Map();
  for (const { benchmark } of records) versionsOfTemplate.set(benchmark.scenario_id, new Set([...(versionsOfTemplate.get(benchmark.scenario_id) ?? []), benchmark.suite_version]));
  const mixedTemplates = [...versionsOfTemplate].filter(([, set]) => set.size > 1).map(([id]) => id);
  for (const key of ["protocol_version", "suite_version", "metric_version", "splits_sha256", "action_level"]) {
    if (key === "suite_version" && perTemplateSuite) {
      if (mixedTemplates.length) warnings.push(`records of ${mixedTemplates.join(", ")} span more than one value of suite_version`);
      continue;
    }
    if (axes[key].length > 1) warnings.push(`records span ${axes[key].length} values of ${key}: ${axes[key].join(", ")}`);
  }
  const plannerVersions = new Map();
  for (const { benchmark: { planner } } of records) {
    const set = plannerVersions.get(planner.name) ?? new Set();
    set.add(`${planner.version}@${planner.sha256}`);
    plannerVersions.set(planner.name, set);
  }
  for (const [name, set] of [...plannerVersions].sort(([a], [b]) => byCodeUnit(a, b))) {
    if (set.size > 1) warnings.push(`planner ${name} appears in ${set.size} versions`);
  }
  return warnings;
}

// `withhold` names a reason that keeps the interval out even when the values vary: "censored" (fix round 1 ruling: values that
// leave out censored vehicles), "truncated" (final review: vehicles unfinished in both runs), "timeouts" (final review: a
// metric that is null on non-exits, so its values cover the finishers only).
function summarizeMetric(values, mixedVersions, withhold = null) {
  const finite = values.filter(Number.isFinite);
  const summary = summarize(finite);
  let reason = null;
  if (summary.n < 2) reason = "n_below_2";
  else if (withhold) reason = withhold;
  else if (summary.min === summary.max) reason = "equal_across_seeds";
  else if (mixedVersions) reason = "mixed_code_versions";
  return { ...summary, ci95: reason ? null : summary.ci95, n_null: values.length - finite.length, ci_absent_reason: reason };
}

function templateRows(records, mixedVersions) {
  const groups = new Map();
  for (const record of records) {
    const key = `${record.benchmark.planner.name}\0${record.benchmark.scenario_id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const rows = [...groups.values()].map(group => {
    const sorted = [...group].sort((a, b) => a.benchmark.seed - b.benchmark.seed);
    const { planner, scenario_id: scenarioId } = sorted[0].benchmark;
    const metrics = {};
    for (const { name, unit, calibration } of METRIC_DEFINITIONS) {
      const rows = sorted.map(record => record.benchmark.metrics.find(metric => metric.name === name) ?? null);
      const values = rows.map(row => row?.value ?? null);
      if (name === "travel_time_s") {
        // Final review fix 5: travel time exists only for episodes that reached the goal; with any null the values are the
        // finishers' alone, so the interval is withheld and the row says what it is conditional on.
        const nNull = values.filter(value => !Number.isFinite(value)).length;
        metrics[name] = { unit, calibration, ...summarizeMetric(values, mixedVersions, nNull > 0 ? "timeouts" : null),
          conditional_on: "goal_reached" };
        continue;
      }
      if (name !== "follower_delay_veh_s") {
        metrics[name] = { unit, calibration, ...summarizeMetric(values, mixedVersions) };
        continue;
      }
      // Coordinator rulings (Tasks 7+8 review, fix round 1): beside the follower-delay mean, the followers compared per seed,
      // the censored vehicles and their lower bound, the vehicles unfinished in both runs, and which seeds were truncated, so a
      // bare 0.0 cannot read as "no delay". Any censored seed withholds the interval; so does any seed with vehicles unfinished
      // in both runs (final review ruling, ci_absent_reason "truncated"): their delay is unknown, not zero.
      const details = rows.map(row => row?.detail ?? null);
      const seedsWhere = test => sorted.filter((record, index) => details[index] && test(details[index]))
        .map(record => record.benchmark.seed);
      const sum = key => details.reduce((total, detail) => total + (detail?.[key] ?? 0), 0);
      const censoredSeeds = seedsWhere(detail => detail.censored_n > 0);
      const unfinishedSeeds = seedsWhere(detail => detail.unfinished_both > 0);
      const withhold = censoredSeeds.length ? "censored" : unfinishedSeeds.length ? "truncated" : null;
      metrics[name] = { unit, calibration, ...summarizeMetric(values, mixedVersions, withhold),
        followers_compared: details.map(detail => detail?.counted ?? null),
        censored_n: sum("censored_n"), censored_lower_bound_veh_s: sum("censored_lower_bound_veh_s"),
        censored_seeds: censoredSeeds, unfinished_both: sum("unfinished_both"), unfinished_both_seeds: unfinishedSeeds,
        truncated_seeds: seedsWhere(detail => detail.truncated) };
      metrics[name].truncated = metrics[name].truncated_seeds.length > 0;
    }
    const modes = new Map();
    for (const record of sorted) {
      const mode = record.benchmark.planner_mode ?? null;
      if (mode !== null) modes.set(mode, (modes.get(mode) ?? 0) + 1);
    }
    return { planner: planner.name, scenario_id: scenarioId, n_records: sorted.length,
      n_failed: sorted.filter(record => record.status === "failed").length,
      n_timeout: sorted.filter(record => TIMEOUT_REASONS.has(record.benchmark.end_reason)).length,
      n_goal_reached: sorted.filter(record => record.benchmark.end_reason === "goal_reached").length,
      seeds: sorted.map(record => record.benchmark.seed),
      planner_modes: modes.size ? Object.fromEntries([...modes].sort(([a], [b]) => byCodeUnit(a, b))) : null, metrics };
  });
  return rows.sort((a, b) => byCodeUnit(a.planner, b.planner) || scenarioCompare(a.scenario_id, b.scenario_id));
}

const recordOrder = (a, b) => byCodeUnit(a.benchmark.planner.name, b.benchmark.planner.name) ||
  scenarioCompare(a.benchmark.scenario_id, b.benchmark.scenario_id) || a.benchmark.seed - b.benchmark.seed;
const where = record => ({ planner: record.benchmark.planner.name, scenario_id: record.benchmark.scenario_id,
  seed: record.benchmark.seed });

export function buildBenchReport(records) {
  const sorted = [...records].sort(recordOrder);
  const axes = {
    protocol_version: distinct(sorted.map(record => record.benchmark.protocol_version)),
    suite_version: distinct(sorted.map(record => record.benchmark.suite_version)),
    metric_version: distinct(sorted.map(record => record.benchmark.metric_version)),
    splits_sha256: distinct(sorted.map(record => record.benchmark.splits_sha256)),
    action_level: distinct(sorted.map(record => record.benchmark.action_level)),
    code: distinctVersions(sorted),
  };
  const warnings = versionWarnings(sorted, axes);
  const splits = distinct(sorted.map(record => record.benchmark.split)).sort(byCodeUnit).map(split => ({ split,
    splits_sha256: distinct(sorted.filter(record => record.benchmark.split === split).map(record => record.benchmark.splits_sha256)),
    seeds: [...new Set(sorted.filter(record => record.benchmark.split === split).map(record => record.benchmark.seed))]
      .sort((a, b) => a - b) }));
  const testSplitUsed = splits.some(row => row.split === "test");
  if (testSplitUsed) warnings.push("test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)");
  const failures = sorted.filter(record => record.status === "failed").map(record => ({ ...where(record),
    end_reason: record.benchmark.end_reason, error: record.error }));
  const timeouts = sorted.filter(record => record.status !== "failed" && TIMEOUT_REASONS.has(record.benchmark.end_reason))
    .map(record => ({ ...where(record), end_reason: record.benchmark.end_reason, end_detail: record.benchmark.end_detail }));
  // Fix round 1: a reference run that failed while the planner's ran (its follower delay is then null).
  const referenceFailures = sorted.filter(record => record.benchmark.reference_error).map(record => ({ ...where(record),
    error: record.benchmark.reference_error }));
  if (referenceFailures.length) {
    warnings.push(`${referenceFailures.length} reference episode(s) failed; their follower delay is null (reference_failures)`);
  }
  const recordErrors = sorted.filter(record => record.benchmark.record_error).map(record => ({ ...where(record),
    message: record.benchmark.record_error }));
  if (recordErrors.length) {
    warnings.push(`${recordErrors.length} episode record(s) could not be written; their files may be partial (record_errors)`);
  }
  const body = {
    schema: BENCH_REPORT_SCHEMA,
    panel: "L0 metric panel: no NFS, no single score and no ranking at L0 (spec §5.5, §6.3(c)); L0 cannot assess safety",
    nfs: { value: null, reason: "NFS is scored at L1 and L2 only (spec §6.3(a))" },
    determinism: { status: "not_audited", note: "E4 determinism audit is port/audit.mjs (plan Task 9); each record carries " +
      "scenario_sha256, actions_sha256 and frames_sha256" },
    demand_provenance: "background demand is seeded synthetic demand (port/demand.mjs) at rates led from the source " +
      "scenarios' hand-placed arrivals, not measured field demand (ledger ruling P2, port/suite/CONVERSION.md); results are " +
      "synthetic demand on demo geometry until G4 (spec §6.2)",
    version_axes: axes,
    planners: distinct(sorted.map(record => record.benchmark.planner)),
    splits,
    test_split_used: testSplitUsed,
    episodes: sorted.length,
    templates: templateRows(sorted, axes.code.length > 1),
    failures,
    timeouts,
    reference_failures: referenceFailures,
    record_errors: recordErrors,
    notes: [
      "follower delay: each run is run out past the scenario duration with empty inputs until every vehicle requested by the " +
        "duration has exited, at most 2 x the duration (assumed); signal plans are extended over the run-out (fixed cycles keep " +
        "cycling, one-shot timelines hold their last state, assumed); vehicles unfinished at the cap are censored " +
        "(censored_n, censored_lower_bound_veh_s) and withhold the interval; vehicles unfinished in both runs (for example held " +
        "at a one-shot plan's final red) are counted in unfinished_both, their delay is unknown, and they withhold the interval " +
        "too (ci_absent_reason truncated)",
      "travel_time_s is conditional on goal_reached: it is null on a non-exit, and with any null its interval is withheld " +
        "(ci_absent_reason timeouts) because the values cover the finishers only",
      "follower delay after ego_blocked: the run-out hands the ego back to the rule layer (empty proposal, assumed), so " +
        "the followers' delay after that tick is not the planner's doing",
    ],
    calibration: METRIC_DEFINITIONS.map(({ name, unit, calibration, blocking_goal: blockingGoal, basis }) => ({ name, unit,
      calibration, blocking_goal: blockingGoal, basis })),
    warnings,
  };
  const wall = sorted.map(record => record.wall_s);
  const started = sorted.map(record => record.started_at).filter(Boolean).sort(byCodeUnit);
  const ended = sorted.map(record => record.ended_at).filter(Boolean).sort(byCodeUnit);
  return { ...body, content_sha256: sha256Hex(canonicalJson(body)),
    timing: { first_started_at: started[0] ?? null, last_ended_at: ended.at(-1) ?? null, episode_wall_s: summarize(wall) } };
}

// --- v1 report (G32 v0.3 Task 10a) -------------------------------------------------------------------------------------------------
// junction-bench-report-v2: the v1 panel (port/metrics/v1.mjs) per planner and template for the v1 suite (port/suite/v1/index.mjs) run
// on the C++ core by port/bench-v1.mjs, plus the OFF-group cell checks of the matrix cells. Still no ranking and no single score.
export const BENCH_REPORT_V2_SCHEMA = "junction-bench-report-v2";
const V1_SCENARIO_ORDER = new Map(listV1Scenarios().map(({ id }, index) => [id, index]));
const v1ScenarioCompare = (a, b) => (V1_SCENARIO_ORDER.get(a) ?? Infinity) - (V1_SCENARIO_ORDER.get(b) ?? Infinity) || byCodeUnit(a, b);

function v1TemplateRows(records, mixedVersions) {
  const groups = new Map();
  for (const record of records) {
    const key = `${record.benchmark.planner.name}\0${record.benchmark.scenario_id}`;
    if (!groups.has(key)) groups.set(key, []);
    groups.get(key).push(record);
  }
  const rows = [...groups.values()].map(group => {
    const sorted = [...group].sort((a, b) => a.benchmark.seed - b.benchmark.seed);
    const { planner, scenario_id: scenarioId, cell } = sorted[0].benchmark;
    const metrics = {};
    for (const { name, unit, calibration } of V1_METRIC_DEFINITIONS) {
      const values = sorted.map(record => record.benchmark.metrics.find(metric => metric.name === name)?.value ?? null);
      metrics[name] = { unit, calibration, ...summarizeMetric(values, mixedVersions) };
    }
    const incidents = sorted.flatMap(record => (record.benchmark.metrics.find(metric => metric.name === "collisions")?.detail?.incidents ?? [])
      .map(({ other_id: otherId, first_tick: tick, type, zone, at_fault: atFault }) => ({ seed: record.benchmark.seed, other_id: otherId, first_tick: tick, type, zone, at_fault: atFault })));
    const endReasons = {};
    for (const record of sorted) { const reason = record.benchmark.end_reason ?? "none"; endReasons[reason] = (endReasons[reason] ?? 0) + 1; }
    return { planner: planner.name, scenario_id: scenarioId, cell: cell ?? null, n_records: sorted.length,
      n_failed: sorted.filter(record => record.status === "failed").length,
      n_goal_reached: sorted.filter(record => record.benchmark.end_reason === "goal_reached").length,
      end_reasons: Object.fromEntries(Object.entries(endReasons).sort(([a], [b]) => byCodeUnit(a, b))),
      seeds: sorted.map(record => record.benchmark.seed), collision_incidents: incidents, metrics };
  });
  return rows.sort((a, b) => byCodeUnit(a.planner, b.planner) || v1ScenarioCompare(a.scenario_id, b.scenario_id));
}

export function buildV1Report(records, { perTemplateSuite = false } = {}) {
  const sorted = [...records].sort((a, b) => byCodeUnit(a.benchmark.planner.name, b.benchmark.planner.name) ||
    v1ScenarioCompare(a.benchmark.scenario_id, b.benchmark.scenario_id) || a.benchmark.seed - b.benchmark.seed);
  const axes = {
    protocol_version: distinct(sorted.map(record => record.benchmark.protocol_version)),
    suite_version: distinct(sorted.map(record => record.benchmark.suite_version)),
    metric_version: distinct(sorted.map(record => record.benchmark.metric_version)),
    splits_sha256: distinct(sorted.map(record => record.benchmark.splits_sha256)),
    action_level: distinct(sorted.map(record => record.benchmark.action_level)),
    interaction: distinct(sorted.map(record => record.benchmark.interaction)),
    code: distinctVersions(sorted),
  };
  const warnings = versionWarnings(sorted, axes, { perTemplateSuite });
  const multiSuite = perTemplateSuite && axes.suite_version.length > 1 ? { versions: axes.suite_version,
    templates_by_version: Object.fromEntries(axes.suite_version.map(version => [version, [...new Set(sorted.filter(record => record.benchmark.suite_version === version).map(record => record.benchmark.scenario_id))]
      .sort(v1ScenarioCompare)])),
    note: "suite-v2 list: suite_version is a property of the template (each template keeps the version of the suite it comes from), so the version axis spans several values by design; `suite.version` is the v1 suite's" } : null;
  // The switch state is a property of the template (the 9b cells run lateral-only, the rest with the switch absent), so only one template
  // spanning two states is a mixed run.
  const states = new Map();
  for (const record of sorted) states.set(record.benchmark.scenario_id, new Set([...(states.get(record.benchmark.scenario_id) ?? []), record.benchmark.interaction]));
  const mixed = [...states].filter(([, set]) => set.size > 1).map(([id]) => id);
  if (mixed.length) warnings.push(`records of ${mixed.join(", ")} span more than one interaction switch state`);
  const splits = distinct(sorted.map(record => record.benchmark.split)).sort(byCodeUnit).map(split => ({ split,
    splits_sha256: distinct(sorted.filter(record => record.benchmark.split === split).map(record => record.benchmark.splits_sha256)),
    seeds: [...new Set(sorted.filter(record => record.benchmark.split === split).map(record => record.benchmark.seed))].sort((a, b) => a - b) }));
  const testSplitUsed = splits.some(row => row.split === "test");
  if (testSplitUsed) warnings.push("test-split seeds were run (explicit --split test); they must not be used for tuning (spec §6.2)");
  const where = record => ({ planner: record.benchmark.planner.name, scenario_id: record.benchmark.scenario_id, seed: record.benchmark.seed });
  const failures = sorted.filter(record => record.status === "failed").map(record => ({ ...where(record), end_reason: record.benchmark.end_reason, error: record.error }));
  const timeouts = sorted.filter(record => record.status !== "failed" && TIMEOUT_REASONS.has(record.benchmark.end_reason))
    .map(record => ({ ...where(record), end_reason: record.benchmark.end_reason }));
  const recordErrors = sorted.filter(record => record.benchmark.record_error).map(record => ({ ...where(record), message: record.benchmark.record_error }));
  if (recordErrors.length) warnings.push(`${recordErrors.length} episode record(s) could not be written; their files may be partial (record_errors)`);
  const onGroup = axes.interaction.includes("on"), offGroup = axes.interaction.some(state => state !== "on");
  const checked = sorted.filter(record => record.benchmark.cell_check);
  const cellRows = checked.map(record => ({ ...where(record), cell: record.benchmark.cell, ok: record.benchmark.cell_check.ok,
    failed: record.benchmark.cell_check.failed, counts: record.benchmark.cell_check.counts, six_mps2_reached: record.benchmark.cell_check.six_mps2_reached,
    end_reason: record.benchmark.end_reason }));
  const body = {
    schema: BENCH_REPORT_V2_SCHEMA,
    panel: "v1 metric panel: collisions with nuPlan fault classes, minimum time headway and TTC, hard and emergency brakes, completion; " +
      "no single score and no ranking (spec §6.3(c)); behavioural realism is unvalidated until G4",
    nfs: { value: null, reason: "no nuPlan formula score in v0.3 (plan section 8: deferred)" },
    suite: { version: V1_SUITE_VERSION, ...(multiSuite && { multi_suite: multiSuite }), interaction: onGroup ? (offGroup ? "mixed" : "on") : INTERACTION_SWITCH, backend: "cpp",
      note: onGroup
        ? "ON group: closed_loop.interaction enabled (reaction, jerk, intrusion, sidestep; unfitted priors, seed = master seed); the checks are research/g32/v1-checks-on.mjs"
        : "OFF group: the v0.3 interaction switch is absent, the C++ core at its status quo (phase 1b on); the Task 9b cells E1, E2, L2, S1, S2, R2 run with only closed_loop.interaction.lateral on (benchmark.interaction \"lateral\"), N2 with the switch absent" },
    demand_provenance: "v0 templates: seeded synthetic demand at rates led from the source scenarios' hand-placed arrivals (ledger ruling P2); " +
      "matrix cells: fixed demonstration scenarios on a synthetic two-lane road (research/g32/v1-probe.mjs geometry), one run per cell; none is measured field data",
    version_axes: axes,
    planners: distinct(sorted.map(record => record.benchmark.planner)),
    splits, test_split_used: testSplitUsed, episodes: sorted.length,
    templates: v1TemplateRows(sorted, axes.code.length > 1),
    cells: { checked: cellRows.length, passed: cellRows.filter(row => row.ok).length, failed: cellRows.filter(row => !row.ok).map(row => row.cell),
      six_mps2_reached: Object.fromEntries(cellRows.filter(row => row.six_mps2_reached !== null).map(row => [row.cell, row.six_mps2_reached])), rows: cellRows },
    failures, timeouts, record_errors: recordErrors,
    notes: [
      "an ego contact ends the episode (ego_collision, terminated), so the panel counts at most one incident per contact run; tolerated_touch events are never collisions",
      "completion_ratio is the ego's progress over the lane length of its route; the matrix cells are event windows on a 900 m lane, not trips, so goal_reached is not expected there",
      "min_ttc_s and min_thw_s are null when the ego never had a lead in its path or never closed on it (not zero)",
      "E3, L3 and S3 ask -6.0 m/s2 of the scripted braking car; the core caps it at the 4.0 m/s2 car capability (OFF), so no emergency (6 m/s2) brake is counted and the cells record six_mps2_reached false; ON carries a 6.0 m/s2 override on that car only and records six_mps2_reached true",
      "a failed-check cell lists the failed assertion names; the assertions of status_quo kind (OFF only) compare to the Task 2 probe, hard kind are bounds with a written source, record kind never fail",
    ],
    calibration: V1_METRIC_DEFINITIONS.map(({ name, unit, calibration, blocking_goal: blockingGoal, basis }) => ({ name, unit, calibration, blocking_goal: blockingGoal, basis })),
    warnings,
  };
  const wall = sorted.map(record => record.wall_s);
  const started = sorted.map(record => record.started_at).filter(Boolean).sort(byCodeUnit);
  const ended = sorted.map(record => record.ended_at).filter(Boolean).sort(byCodeUnit);
  return { ...body, content_sha256: sha256Hex(canonicalJson(body)),
    timing: { first_started_at: started[0] ?? null, last_ended_at: ended.at(-1) ?? null, episode_wall_s: summarize(wall) } };
}
