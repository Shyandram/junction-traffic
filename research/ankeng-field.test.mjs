import assert from "node:assert/strict";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { readJson } from "./scene-input.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { compareAnkengMergePolicies, completeVdInputWindows, createConditionalVdScenario, runConditionalVdStudy } from "./vd-conditional-trial.mjs";

async function example(holdoutName = "ankeng-vd-holdout") {
  const anchor = "research/fixtures/ankeng-vd/field-map-source";
  const dataset = name => loadFreewayVdStudy(`${name}/study.json`, `${name}/VD.xml`, name);
  const [axis, markers, topology, calibration, validation] = await Promise.all([
    readJson(`${anchor}/corridor.json`), readFile(`${anchor}/mileage-markers.csv`, "utf8"), readJson(`${anchor}/osm-topology.json`),
    dataset("research/fixtures/ankeng-vd-calibration"), dataset(`research/fixtures/${holdoutName}`),
  ]);
  return { model: createAnkengModel(axis, parseAnkengMileMarkers(markers), calibration.inventory, topology),
    calibration: calibration.field, validation: validation.field };
}

test("registers the four-to-three measured road section and preserves the holdout gap", async () => {
  const { model, validation } = await example();
  assert(model.geometry.axis_distance_m > 790 && model.geometry.axis_distance_m < 810);
  assert(model.geometry.lane_drop.downstream_of_inlet_m > 18 && model.geometry.lane_drop.downstream_of_inlet_m < 22);
  assert.deepEqual(model.detectorBindings.map(({ lanes }) => lanes.length), [4, 3]);
  assert.equal(model.map.lanes.filter(lane => lane.road_class === "tunnel").length, 3);
  assert(model.map.lanes.every(lane => lane.allowed_types.join() === "car"));
  const windows = completeVdInputWindows(validation, model.routes, 3);
  assert.deepEqual(windows.map(({ start_minute_index, minutes }) => [start_minute_index, minutes]), [[0, 12], [13, 38]]);
  assert.throws(() => createConditionalVdScenario(model, validation, { start_minute_index: 11, minutes: 3 }, 8, "test"), /contiguous/i);
  const scenario = createConditionalVdScenario(model, validation, windows[0], 8, "test");
  assert.equal(scenario.arrivals.length, 974);
  assert(scenario.arrivals.some(arrival => arrival.vd_origin.car_proxy));
  assert.doesNotThrow(() => createSimVdObserver(scenario, model.detectorBindings));
});

// G27 1b Task 5 (D58, study outcome, user decision 2026-12-01). Two minutes of the calibration day pick the speed floor from [8, 12, 16], and the choice is a tie broken by
// the speed error under pre-g27 (census-task-5.md, T3 diagnosis), so the original tests pin "pre-g27" through the test-only switch
// and the "(g27-1b)" twins assert structure under "off", not the selected value or the bias thresholds. The switch is set around the
// synchronous study calls only.
function withSwitch(value, run) {
  const saved = process.env.JUNCTION_BEHAVIOUR_LEGACY;
  // The switch knows "pre-g27" and unset; "off" is the unset state.
  if (value === undefined || value === "off") delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = value;
  try { return run(); } finally { if (saved === undefined) delete process.env.JUNCTION_BEHAVIOUR_LEGACY; else process.env.JUNCTION_BEHAVIOUR_LEGACY = saved; }
}

test("selects a policy using March 17 and evaluates frozen choices on 46 matched March 24 minutes", async () => {
  const { model, calibration, validation } = await example();
  assert.throws(() => runConditionalVdStudy(model, calibration, calibration), /different local date/i);
  const report = withSwitch("pre-g27", () => runConditionalVdStudy(model, calibration, validation));
  assert.equal(report.training.summary.volume.paired_minutes, 2);
  assert.equal(report.selected_min_cruise_mps, 8);
  assert.equal(report.holdout.min_cruise_mps, report.selected_min_cruise_mps);
  assert.equal(report.holdout.summary.volume.paired_minutes, 46);
  assert.equal(report.holdout.summary.speed_kph.paired_minutes, 46);
  assert(report.holdout.summary.volume.bias < -18 && report.holdout.summary.speed_kph.bias < -17);
  for (const row of report.holdout.accounting) {
    assert.equal(row.requests, row.completed + row.queued_at_end + row.on_road_at_end);
  }
});

test("selects a policy using March 17 and evaluates frozen choices on 46 matched March 24 minutes (g27-1b)", async () => {
  const { model, calibration, validation } = await example();
  const report = withSwitch("off", () => runConditionalVdStudy(model, calibration, validation));
  assert.equal(report.training.summary.volume.paired_minutes, 2);
  assert.ok([8, 12, 16].includes(report.selected_min_cruise_mps), "the selected floor is one of the candidates");
  assert.equal(report.holdout.min_cruise_mps, report.selected_min_cruise_mps);
  assert.equal(report.holdout.summary.volume.paired_minutes, 46);
  assert.equal(report.holdout.summary.speed_kph.paired_minutes, 46);
  for (const row of report.holdout.accounting) {
    assert.equal(row.requests, row.completed + row.queued_at_end + row.on_road_at_end);
  }
});

test("evaluates both merge policies on the same unseen labels and exactly the same boundary demand", async () => {
  const { model, calibration, validation } = await example("ankeng-vd-holdout-20250331");
  const report = withSwitch("pre-g27", () => compareAnkengMergePolicies(model, calibration, validation));
  assert.equal(report.training_start_at.slice(0, 10), "2025-03-17");
  assert.equal(report.holdout_start_at.slice(0, 10), "2025-03-31");
  assert.equal(report.selected_min_cruise_mps, 8);
  assert.equal(report.exclusive.min_cruise_mps, report.approach_following.min_cruise_mps);
  assert.equal(report.common_sample_scores.volume.exclusive.paired_minutes, 40);
  assert.equal(report.common_sample_scores.volume.approach_following.paired_minutes, 40);
  assert.deepEqual(report.exclusive.accounting.map(row => row.demand_sha256), report.approach_following.accounting.map(row => row.demand_sha256));
  assert.equal(report.approach_following.modeled_merge.crossings_by_approach["ankeng-before-2"] > 0, true);
  assert.equal(report.approach_following.modeled_merge.crossings_by_approach["ankeng-before-3"] > 0, true);
  assert.notDeepEqual(report.exclusive.modeled_merge, report.approach_following.modeled_merge);
});

test("evaluates both merge policies on the same unseen labels and exactly the same boundary demand (g27-1b)", async () => {
  const { model, calibration, validation } = await example("ankeng-vd-holdout-20250331");
  const report = withSwitch("off", () => compareAnkengMergePolicies(model, calibration, validation));
  assert.equal(report.training_start_at.slice(0, 10), "2025-03-17");
  assert.equal(report.holdout_start_at.slice(0, 10), "2025-03-31");
  assert.ok([8, 12, 16].includes(report.selected_min_cruise_mps), "the selected floor is one of the candidates");
  assert.equal(report.exclusive.min_cruise_mps, report.approach_following.min_cruise_mps);
  assert.equal(report.common_sample_scores.volume.exclusive.paired_minutes, 40);
  assert.equal(report.common_sample_scores.volume.approach_following.paired_minutes, 40);
  assert.deepEqual(report.exclusive.accounting.map(row => row.demand_sha256), report.approach_following.accounting.map(row => row.demand_sha256));
  // Structure, not fitted values: the approach-following policy merges from both side approaches and differs from the exclusive policy.
  assert.equal(report.approach_following.modeled_merge.crossings_by_approach["ankeng-before-2"] > 0, true);
  assert.equal(report.approach_following.modeled_merge.crossings_by_approach["ankeng-before-3"] > 0, true);
  assert.notDeepEqual(report.exclusive.modeled_merge, report.approach_following.modeled_merge);
});
