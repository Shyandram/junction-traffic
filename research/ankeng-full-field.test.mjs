import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { createAnkengModel, parseAnkengMileMarkers } from "./ankeng-corridor.mjs";
import { loadFreewayVdStudy } from "./freeway-vd-input.mjs";
import { createLaneNetwork } from "./road-map.mjs";
import { compileRoutes, poseAt } from "./route-geometry.mjs";
import { readJson } from "./scene-input.mjs";
import { createSimVdObserver } from "./sim-vd.mjs";
import { CorridorWorld } from "./corridor-world.mjs";
import { compareAnkengDropHold, compareAnkengEsAlignment, compareAnkengLaneChangeCommitment, compareAnkengLaneDistribution, compareAnkengRampCapacity,
  compareAnkengProtectedHeadway, createAnkengProtectedHeadwayScenario,
  compareAnkengProtectedMergeRelease, createAnkengProtectedMergeReleaseScenario,
  createAnkengCorridorStopSafeScenario,
  compareAnkengCapacityTransfer, createAnkengCapacityTransferScenario,
  createAnkengUpstreamLaneDistributionScenario,
  compareAnkengRampConfluenceRelease, createAnkengRampConfluenceReleaseScenario,
  compareAnkengWarmup, createAnkengWarmupScenario,
  createAnkengCapacityWarmupScenario,
  createAnkengDetectorEntryScenario,
  compareAnkengTransferChain, compareAnkengVehicleClasses, compareAnkengZipper, createAnkengAdmissionScenario, createAnkengCapacityScenario,
  createAnkengLaneChangeCommitmentScenario, createAnkengLaneDistributionScenario,
  createAnkengDropHoldScenario, createAnkengEsAlignmentScenario, createAnkengTransferChainScenario, createAnkengVehicleClassScenario, createAnkengZipperScenario,
  createConditionalVdScenario, evaluateAnkengRampStudy,
  scoreAnkengSumoBaseline } from "./vd-conditional-trial.mjs";

const fixture = "research/fixtures/ankeng-vd/field-map-source";

test("Ankeng corridor stop-safe trial isolates the upstream reservations", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const variants = new Map([
    ["short-stop-safe-14", []], ["stop-safe-ramp-confluence-14", ["ankeng-ramp-connector-1"]],
    ["stop-safe-mainline-connector-14", ["ankeng-before-3"]],
    ["stop-safe-all-merges-14", ["ankeng-ramp-connector-1", "ankeng-before-3"]],
  ]);
  const baseline = createAnkengCorridorStopSafeScenario(model, short, "short-stop-safe-14", 0);
  for (const [name, changed] of variants) {
    const scenario = createAnkengCorridorStopSafeScenario(model, short, name, 0);
    assert.deepEqual(scenario.arrivals, baseline.arrivals);
    assert.deepEqual(scenario.manifest.closed_loop, baseline.manifest.closed_loop);
    const map = structuredClone(scenario.map);
    for (const id of changed) {
      const zone = map.merge_zones.find(row => row.target_lane_id === id);
      assert.equal(zone.mode, "predictive_zipper");
      assert.equal(zone.zipper_turn_policy, "prefer_ready_rival");
      assert.equal(zone.zipper_approach_policy, "stop_safe");
      delete zone.mode;
      delete zone.zipper_turn_policy;
      delete zone.zipper_approach_policy;
    }
    assert.deepEqual(map, baseline.map);
  }
});

async function base(name) {
  const directory = `research/fixtures/${name}`;
  const [source, markers, topology, { inventory, field }] = await Promise.all([
    readJson(`${fixture}/corridor.json`), readFile(`${fixture}/mileage-markers.csv`, "utf8"), readJson(`${fixture}/osm-topology.json`),
    loadFreewayVdStudy(`${directory}/study.json`, `${directory}/VD.xml`, directory),
  ]);
  return { model: createAnkengModel(source, parseAnkengMileMarkers(markers), inventory, topology, { includeRamps: true }), field };
}

test("Ankeng upstream lane distribution keeps demand fixed and staggers inward transfers", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const [baseline, mainline, ramp] = ["capacity-fixed-14", "upstream-mainline-14", "upstream-mainline-and-ramp-14"]
    .map(variant => createAnkengUpstreamLaneDistributionScenario(model, short, variant, 0));
  assert.deepEqual(baseline, createAnkengCapacityTransferScenario(model, short, "capacity-fixed-14", 0));
  for (const candidate of [mainline, ramp]) {
    assert.deepEqual(candidate.arrivals, baseline.arrivals);
    const { lane_change_zones, ...map } = candidate.map;
    assert.deepEqual(map, baseline.map);
    for (const zone of lane_change_zones) assert.deepEqual(zone.allowed_types, ["car"]);
    new CorridorWorld().reset(candidate);
  }
  assert.deepEqual(mainline.map.lane_change_zones, ramp.map.lane_change_zones.slice(0, 2));
  for (const [first, next] of [ramp.map.lane_change_zones.slice(0, 2), ramp.map.lane_change_zones.slice(2, 4),
    ramp.map.lane_change_zones.slice(3, 5)]) {
    assert.equal(first.target_lane_id, next.source_lane_id);
    assert(first.target_s_m[1] < next.source_s_m[0]);
  }
});

test("Ankeng warmup pairs common demand and grades the same observed minutes", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 16, bins: field.bins.slice(0, 16) };
  const four = createAnkengWarmupScenario(model, short, "warmup-4", 0);
  const fifteen = createAnkengWarmupScenario(model, short, "warmup-15", 0);
  assert.deepEqual(fifteen.map, four.map);
  assert.equal(four.manifest.duration_ticks, 3000);
  assert.equal(fifteen.manifest.duration_ticks, 9600);
  const report = compareAnkengWarmup(model, short);
  const [a, b] = Object.values(report.variants).map(row => row.accounting[0]);
  assert.equal(a.shared_demand_sha256, b.shared_demand_sha256);
  assert(a.at_scoring_start.on_road > 0 && b.at_scoring_start.on_road > 0);
  assert.equal(report.common_sample_scores.downstream.volume["warmup-4"].paired_minutes, 1);
  assert.equal(report.variants["warmup-4"].downstream_minutes[0].minute_index, 15);
  const budget = report.variants["warmup-4"].station_flow_budget;
  assert.equal(budget.paired_minutes, 1);
  assert.equal(budget.totals.requested, budget.totals.field.inlet);
  assert.equal(budget.simulated_inlet_basis, "admission_event_proxy_for_field_inlet");
  assert.equal(budget.totals.simulated.inlet, budget.totals.admitted);
  assert(budget.totals.admitted > 0);
  assert.equal(budget.totals.gap_at_inlet + budget.totals.gap_added_to_merge + budget.totals.gap_added_to_outlet,
    budget.totals.gap_at_outlet);
  const missing = { ...short, bins: [short.bins[0], { ...short.bins[1], detectors: [] }, ...short.bins.slice(2)] };
  assert.equal(compareAnkengWarmup(model, missing).status, "insufficient_contiguous_input");

  const april14 = await base("ankeng-vd-holdout-20250414");
  const cold = createAnkengWarmupScenario(april14.model, april14.field, "warmup-4", 0);
  const warm = createAnkengWarmupScenario(april14.model, april14.field, "warmup-15", 0);
  const rebased = warm.arrivals.filter(row => row.tick > 6600).map(row => ({ ...row, tick: row.tick - 6600 }));
  assert.deepEqual(cold.arrivals, rebased);
});

test("Ankeng detector-entry alignment preserves downstream geometry and enables inlet measurements", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 16, bins: field.bins.slice(0, 16) };
  const [baseScenario, aligned] = ["original-entry", "detector-entry"].map(variant =>
    createAnkengDetectorEntryScenario(model, short, variant, 0));
  assert.deepEqual(aligned.arrivals, baseScenario.arrivals);
  assert.deepEqual(aligned.map.merge_zones, baseScenario.map.merge_zones);
  assert.equal(aligned.manifest.generation.detector_entry.lanes.length, 6);
  for (const row of aligned.manifest.generation.detector_entry.lanes) {
    assert(row.original_front_from_line_m > 9 && row.aligned_front_from_line_m < -0.25);
    const oldLane = baseScenario.map.lanes.find(lane => lane.id === row.lane_id);
    const newLane = aligned.map.lanes.find(lane => lane.id === row.lane_id);
    assert.deepEqual(newLane.centerline_m.slice(1), oldLane.centerline_m);
  }
  const scores = [baseScenario, aligned].map(scenario => {
    const observer = createSimVdObserver(scenario, model.detectorBindings);
    const world = new CorridorWorld();
    observer.step(world.reset(scenario));
    for (let tick = 1; tick <= 600; tick++) observer.step(world.step().observation);
    const inletIds = new Set(model.routes.map(route => route.detector_id));
    return observer.result()[0].detectors.filter(row => inletIds.has(row.id))
      .reduce((sum, row) => sum + row.lanes.reduce((n, lane) => n + lane.volume, 0), 0);
  });
  assert.equal(scores[0], 0);
  assert(scores[1] > 0);
});

test("Ankeng protected headway study changes only following on both recorded days", async () => {
  const names = ["protected-legacy-14", "protected-headway-1s-14", "protected-headway-0.5s-14"];
  for (const date of ["20250414", "20250421"]) {
    const { model, field } = await base(`ankeng-vd-holdout-${date}`);
    const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
    const [baseline, ordinary, shortHeadway] = names.map(name => createAnkengProtectedHeadwayScenario(model, short, name, 0));
    assert(baseline.map.path_conflicts.length > 0);
    assert(baseline.arrivals.some(row => row.type === "heavy_vehicle" || row.type === "articulated_vehicle"));
    for (const changed of [ordinary, shortHeadway]) {
      assert.deepEqual(changed.arrivals, baseline.arrivals);
      assert.deepEqual(changed.map, baseline.map);
    }
    assert.deepEqual(ordinary.manifest.closed_loop, { ...baseline.manifest.closed_loop,
      following: "leader-braking-v1", leader_headway_s: 1 });
    assert.deepEqual(shortHeadway.manifest.closed_loop, { ...ordinary.manifest.closed_loop, leader_headway_s: 0.5 });
    const report = compareAnkengProtectedHeadway(model, short);
    assert.equal(report.status, "evaluated");
    assert.deepEqual(Object.keys(report.variants), names);
    assert.equal(report.variants[names[2]].leader_headway_s, 0.5);
    for (const run of Object.values(report.variants)) {
      const [sample] = run.accounting;
      assert.equal(sample.demand_sha256, report.variants[names[0]].accounting[0].demand_sha256);
      assert.equal(sample.requests, sample.completed + sample.queued_at_end + sample.on_road_at_end);
      assert(sample.corridor_footprints);
    }
  }
});

test("Ankeng merge release changes only the protected final merge mode", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const modes = { "protected-exclusive-14": "exclusive", "protected-following-14": "approach_following",
    "protected-zipper-14": "predictive_zipper" };
  const names = Object.keys(modes);
  const [baseline, ...alternatives] = names.map(name => createAnkengProtectedMergeReleaseScenario(model, short, name, 0));
  const target = "ankeng-after-drop-2";
  assert(baseline.map.path_conflicts.length > 0);
  assert(baseline.map.merge_zones.find(zone => zone.target_lane_id === target).approach_hold_by_type_m);
  for (const [index, candidate] of alternatives.entries()) {
    assert.deepEqual(candidate.arrivals, baseline.arrivals);
    assert.deepEqual(candidate.manifest.closed_loop, baseline.manifest.closed_loop);
    const map = structuredClone(candidate.map);
    const zone = map.merge_zones.find(row => row.target_lane_id === target);
    assert.equal(zone.mode, modes[names[index + 1]]);
    delete zone.mode;
    assert.deepEqual(map, baseline.map);
  }
  const report = compareAnkengProtectedMergeRelease(model, short);
  assert.deepEqual(Object.keys(report.variants), names);
  for (const [name, run] of Object.entries(report.variants)) {
    const [sample] = run.accounting;
    assert.equal(run.merge_mode, modes[name]);
    assert.equal(sample.demand_sha256, report.variants[names[0]].accounting[0].demand_sha256);
    assert.equal(sample.requests, sample.completed + sample.queued_at_end + sample.on_road_at_end);
    assert.equal(sample.corridor_footprints.frames_checked, 3000);
  }
});

test("Ankeng ramp release changes only the WS and ES confluence ordering", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const baseline = createAnkengProtectedMergeReleaseScenario(model, short, "protected-exclusive-14", 0);
  const trial = createAnkengRampConfluenceReleaseScenario(model, short, "ramp-confluence-ready-rival-14", 0);
  assert.deepEqual(trial.arrivals, baseline.arrivals);
  assert.deepEqual(trial.manifest.closed_loop, baseline.manifest.closed_loop);
  const map = structuredClone(trial.map);
  const zone = map.merge_zones.find(row => row.approach_lane_ids.includes("ankeng-ramp-ws-0"));
  assert.equal(zone.mode, "predictive_zipper");
  assert.equal(zone.zipper_turn_policy, "prefer_ready_rival");
  delete zone.mode;
  delete zone.zipper_turn_policy;
  assert.deepEqual(map, baseline.map);
  const { variants } = compareAnkengRampConfluenceRelease(model, short);
  assert.equal(Object.keys(variants).length, 2);
  for (const arm of Object.values(variants)) {
    const [row] = arm.accounting;
    assert.equal(row.queue_bottleneck.measured_ticks, 3000);
    assert.equal(row.flow_stages.total.pending, row.queued_at_end);
  }
});

test("Ankeng lane distribution varies only the assumed lane-change window", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const names = ["fixed-lanes-14", "upstream-2to1-14", "downstream-2to1-14"];
  const [fixed, upstream, downstream] = names.map(name => createAnkengLaneDistributionScenario(model, short, name, 0));
  for (const changed of [upstream, downstream]) {
    const { lane_change_zones, ...map } = changed.map;
    assert.deepEqual(map, fixed.map);
    assert.deepEqual(changed.arrivals, fixed.arrivals);
    assert.equal(lane_change_zones.length, 1);
    assert.equal(changed.manifest.generation.lane_change_trial.marking_permission, "hypothetical-unverified");
  }
  assert.equal(fixed.map.lane_change_zones, undefined);
  assert(fixed.arrivals.every(row => row.destination_group_id === fixed.map.destination_groups[0].id));
  assertEqualTrialLanes(upstream, "before");
  assertEqualTrialLanes(downstream, "after-drop");
  const result = compareAnkengLaneDistribution(model, short);
  assert.equal(result.lane_distribution.paired_minutes, 1);
  const runs = Object.values(result.variants);
  assert.equal(new Set(runs.map(row => row.accounting[0].demand_sha256)).size, 1);
  assert(runs.every(row => row.accounting[0].lane_change_footprints.frames_checked === 3000));
  assert.deepEqual(Object.keys(result.variants), names);
});

test("Ankeng capacity and transfer arms change only the screened clearance and surveyed transfer window", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const names = ["capacity-fixed-14", "capacity-short-14", "capacity-transfer-14", "capacity-short-transfer-14"];
  const [fixed, shorter, transfer, both] = names.map(name => createAnkengCapacityTransferScenario(model, short, name, 0));
  for (const candidate of [shorter, transfer, both]) assert.deepEqual(candidate.arrivals, fixed.arrivals);
  assert.deepEqual(both.map.lane_change_zones, transfer.map.lane_change_zones);
  assert.deepEqual(both.map.merge_zones, shorter.map.merge_zones);
  assert.equal(fixed.map.lane_change_zones, undefined);
  const final = both.map.merge_zones.find(row => row.target_lane_id === "ankeng-after-drop-2");
  assert.equal(final.outlet_clearance_m, 0.25);
  const { variants, interaction } = compareAnkengCapacityTransfer(model, short);
  assert.deepEqual(Object.keys(variants), names);
  const flow = name => variants[name].summary.volume.simulated_mean;
  assert.equal(interaction.downstream_volume_per_min,
    (flow(names[3]) - flow(names[1])) - (flow(names[2]) - flow(names[0])));
});

function assertEqualTrialLanes(scenario, stem) {
  const [zone] = scenario.map.lane_change_zones;
  assert.equal(zone.source_lane_id, `ankeng-${stem}-2`);
  assert.equal(zone.target_lane_id, `ankeng-${stem}-1`);
  assert.deepEqual(zone.allowed_types, ["car"]);
}

test("Ankeng commitment comparison changes only the reservation rule and audits its transfers", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const legacy = createAnkengLaneChangeCommitmentScenario(model, short, "upstream-legacy-14", 0);
  const guarded = createAnkengLaneChangeCommitmentScenario(model, short, "upstream-progress-14", 0);
  assert.deepEqual(legacy.arrivals, guarded.arrivals);
  assert.deepEqual(guarded.map, { ...legacy.map, lane_change_zones: [
    { ...legacy.map.lane_change_zones[0], commitment_policy: "progress-v1" },
  ] });
  assert.equal(guarded.manifest.generation.lane_change_trial.marking_permission, "hypothetical-unverified");
  const report = compareAnkengLaneChangeCommitment(model, short);
  assert.equal(report.lane_distribution.paired_minutes, 1);
  const [baseline, trial] = Object.values(report.variants).map(row => row.accounting[0]);
  assert.equal(baseline.demand_sha256, trial.demand_sha256);
  assert.equal(baseline.lane_changes.starts, baseline.lane_changes.finishes + baseline.lane_changes.in_progress_at_end);
  assert.equal(trial.lane_change_footprints.frames_checked, 3000);
  assert.equal(typeof trial.lane_changes.longest_stopped_duration_s, "number");
  assert.equal(report.fixed_route_supply, undefined);
});

test("Ankeng inward transfers preserve the same demand and cross-path protection in all three arms", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const variants = ["protected-fixed-14", "protected-postdrop-14", "protected-full-chain-14"];
  const [fixed, postDrop, full] = variants.map(name => createAnkengTransferChainScenario(model, short, name, 0));
  for (const candidate of [postDrop, full]) {
    const { lane_change_zones, ...map } = candidate.map;
    assert.deepEqual(map, fixed.map);
    assert.deepEqual(candidate.arrivals, fixed.arrivals);
    assert.equal(candidate.manifest.generation.lane_change_trial.marking_permission, "hypothetical-unverified");
    assert.equal(lane_change_zones.length, candidate === full ? 4 : 2);
  }
  assert.deepEqual(full.map.lane_change_zones.slice(0, 2), postDrop.map.lane_change_zones);
  const report = compareAnkengTransferChain(model, short);
  assert.equal(report.lane_distribution.paired_minutes, 1);
  assert.equal(report.path_conflict_geometry.zone.id, fixed.map.path_conflicts[0].id);
  const arms = Object.values(report.variants).map(row => row.accounting[0]);
  assert.equal(new Set(arms.map(arm => arm.demand_sha256)).size, 1);
  assert(arms.every(arm => Object.values(arm.transfer_chain.completed_by_zone).reduce((sum, count) => sum + count, 0) === arm.lane_changes.finishes));
});

test("Ankeng ES alignment isolates the change to the two ramp centerlines", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const before = createAnkengEsAlignmentScenario(model, short, "legacy-es-14", 0);
  const after = createAnkengEsAlignmentScenario(model, short, "aligned-es-14", 0);
  assert.deepEqual(after.arrivals, before.arrivals);
  assert.deepEqual(after.manifest.generation.detector_bindings, before.manifest.generation.detector_bindings);
  const altered = [];
  assert.deepEqual({ ...after.map, lanes: [] }, { ...before.map, lanes: [] });
  for (const [index, original] of before.map.lanes.entries()) {
    const updated = after.map.lanes[index];
    if (!/^ankeng-ramp-es-[01]$/.test(original.id)) assert.deepEqual(updated, original);
    else {
      assert.deepEqual({ ...updated, centerline_m: [] }, { ...original, centerline_m: [] });
      assert.notDeepEqual(updated.centerline_m, original.centerline_m);
      altered.push(updated.id);
    }
  }
  assert.deepEqual(altered.sort(), ["ankeng-ramp-es-0", "ankeng-ramp-es-1"]);
  const report = compareAnkengEsAlignment(model, short);
  const [legacy, aligned] = Object.values(report.variants).map(row => row.accounting[0]);
  assert.equal(legacy.demand_sha256, aligned.demand_sha256);
  assert.equal(aligned.corridor_footprints.frames_checked, 3000);
  assert.equal(report.common_sample_scores.downstream.volume["aligned-es-14"].paired_minutes, 1);
});

function distanceToLane([x, y], points) {
  let distance = Infinity;
  for (let index = 1; index < points.length; index++) {
    const [ax, ay] = points[index - 1];
    const [bx, by] = points[index];
    const dx = bx - ax;
    const dy = by - ay;
    const fraction = Math.max(0, Math.min(1, ((x - ax) * dx + (y - ay) * dy) / (dx ** 2 + dy ** 2)));
    distance = Math.min(distance, Math.hypot(x - ax - fraction * dx, y - ay - fraction * dy));
  }
  return distance;
}

test("both Ankeng connector lanes stay clear of continuing traffic before the receiver seam", async () => {
  const { model } = await base("ankeng-vd-holdout-20250414");
  const { map } = model;
  const routeFor = compileRoutes(map);
  const through = map.lanes.filter(lane => /^ankeng-before-[012]$/.test(lane.id));
  const connector = map.lanes.filter(lane => /^ankeng-ramp-connector-[01]$/.test(lane.id));
  assert.equal(through.length, 3);
  assert.equal(connector.length, 2);
  for (const { id } of connector) {
    const route = routeFor([id]);
    let minimum = Infinity;
    for (let before = 0; before <= 150; before += 0.25) {
      const { position_m } = poseAt(route, route.length - before, 0);
      for (const lane of through) minimum = Math.min(minimum, distanceToLane(position_m, lane.centerline_m));
    }
    assert(minimum >= 3, `${id} approaches a through lane within ${minimum.toFixed(2)} m`);
  }
});

test("the three observed inlets route to the tunnel through the published merge order", async () => {
  const { model, field } = await base("ankeng-vd-calibration");
  assert.deepEqual(model.detectorBindings.map(({ id, lanes }) => [id, lanes.length]), [
    ["merge-section", 4], ["downstream", 3], ["mainline-inlet", 3], ["ramp-ws", 1], ["ramp-es", 2],
  ]);
  const network = createLaneNetwork(model.map);
  assert.equal(model.routes.length, 6);
  for (const route of model.routes) {
    const path = network.findRoute(route.start_lane_id, route.end_lane_id, "car");
    assert(path?.length >= 3);
    assert.equal(path.includes("ankeng-before-3"), route.detector_id !== "mainline-inlet");
  }
  assert(model.geometry.upstream.source_to_outlet_axis_distance_m > 1450);
  const scenario = createConditionalVdScenario(model, field, { start_minute_index: 0, minutes: 4 }, 8, "inlet-test");
  assert.equal(scenario.arrivals.length, 281);
  assert.doesNotThrow(() => createSimVdObserver(scenario, model.detectorBindings));
});

test("scores both downstream sections on an independent date and accounts for each inlet", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250407");
  const report = evaluateAnkengRampStudy(model, field);
  assert.equal(report.holdout_start_at.slice(0, 10), "2025-04-07");
  assert.equal(report.min_cruise_mps, 8);
  assert.equal(report.warmup_minutes, 4);
  assert.equal(report.outcomes["merge-section"].summary.volume.paired_minutes, 24);
  assert.equal(report.outcomes.downstream.summary.volume.paired_minutes, 25);
  assert.deepEqual(Object.keys(report.modeled_merge.crossings_by_approach).sort(), ["ankeng-before-2", "ankeng-before-3"]);
  assert.deepEqual(Object.keys(report.modeled_merges).sort(), ["ankeng-after-drop-2", "ankeng-before-3", "ankeng-ramp-connector-1"]);
  assert.deepEqual(Object.keys(report.modeled_merges["ankeng-before-3"].crossings_by_approach).sort(),
    ["ankeng-ramp-connector-0", "ankeng-ramp-connector-1"]);
  for (const row of report.accounting) {
    assert.equal(Object.values(row.requests_by_detector).reduce((sum, count) => sum + count, 0), row.requests);
    assert.equal(row.requests, row.completed + row.queued_at_end + row.on_road_at_end);
    assert.equal(row.connector_footprints.frames_checked, row.minutes * 600);
    assert.equal(row.connector_footprints.overlapping_frames, 0);
  }
});

test("compares guard and cruise changes on identical measured arrivals and paired station samples", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250407");
  // Keep the first scored window and preserve absolute minute indexes and the measured record date.
  const short = { ...field, minutes: 16, bins: field.bins.slice(0, 16) };
  const report = compareAnkengRampCapacity(model, short);
  assert.equal(report.evaluation_start_at, short.start_at);
  const variants = Object.values(report.variants);
  assert.deepEqual(variants.map(({ merge_mode, min_cruise_mps }) => [merge_mode, min_cruise_mps]), [
    ["exclusive", 8], ["exclusive", 14], ["approach_following", 8], ["approach_following", 14],
  ]);
  assert.equal(new Set(variants.map(row => row.accounting[0].boundary_sha256)).size, 1);
  assert(variants.every(row => row.accounting[0].connector_footprints.unique_vehicle_pairs === 0));
  assert.notEqual(variants[0].accounting[0].demand_sha256, variants[1].accounting[0].demand_sha256);
  for (const outcome of Object.values(report.common_sample_scores)) {
    assert.deepEqual(Object.values(outcome.volume).map(row => row.paired_minutes), [3, 3, 3, 3]);
  }
  const supply = report.fixed_route_supply[0].lanes;
  assert.deepEqual(supply.map(row => row.complete_minutes), [7, 7, 7]);
  assert.equal(supply.reduce((sum, row) => sum + row.assigned_arrivals, 0), variants[0].accounting[0].requests);
  assert(supply.some(row => row.excess_over_assigned > 0));
});

test("builds the selected capacity replay from the archived April 14 inventory and full input window", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250414");
  const scenario = createAnkengCapacityScenario(model, field, "approach-following-14", 0);
  assert.equal(scenario.manifest.source.recording_id, "2025-04-14");
  assert.equal(scenario.manifest.duration_ticks, 51 * 600);
  assert.equal(scenario.manifest.generation.min_cruise_mps, 14);
  assert(scenario.arrivals.some(row => row.vd_origin.detector_id === "ramp-ws" && row.entry_speed_mps < row.desired_mps));
  assert(scenario.map.merge_zones.every(zone => zone.mode === "approach_following"));
  assert.throws(() => createAnkengCapacityScenario(model, field, "exclusive-8", 1), /window does not exist/);
});

test("exports matched April 21 measured vehicle class scenarios on the same physical holds", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const legacy = createAnkengCapacityScenario(model, short, "exclusive-14", 0);
  const baseline = createAnkengVehicleClassScenario(model, short, "exclusive-14", 0);
  const measured = createAnkengVehicleClassScenario(model, short, "heavy-classes-14", 0);
  assert.deepEqual(baseline.arrivals, legacy.arrivals.map(row => ({ ...row, entry_front_s_m: 16.5 })));
  assert.deepEqual(baseline.map.lanes, measured.map.lanes.map(lane => ({ ...lane, allowed_types: ["car"] })));
  assert.deepEqual(baseline.manifest.generation.detector_bindings, legacy.manifest.generation.detector_bindings);
  assert.deepEqual(baseline.map.merge_zones, measured.map.merge_zones);
  assert.equal(measured.manifest.source.recording_id, "2025-04-21");
  assert.equal(measured.manifest.generation.vehicle_classes, "measured");
  assert.equal(measured.manifest.generation.entry_front_s_m, 16.5);
  assert.equal(measured.manifest.closed_loop.following, undefined);
  const match = ({ type, vd_origin: { car_proxy, ...vd_origin }, ...row }) => ({ ...row, vd_origin });
  assert.deepEqual(baseline.arrivals.map(match), measured.arrivals.map(match));
  assert.deepEqual(Object.fromEntries(measured.arrivals.map(row => [row.vd_origin.vehicle_class, row.type])), {
    S: "car", L: "heavy_vehicle", T: "articulated_vehicle",
  });
  assert.throws(() => createAnkengVehicleClassScenario(model, short, "moving-leader-14", 0), /vehicle classes variant/);

  const withoutOutcomes = { ...short, bins: short.bins.map(bin => ({ ...bin, detectors: bin.detectors.map(detector =>
    model.outcomeIds.includes(detector.id) ? { id: detector.id,
      lanes: detector.lanes.map(({ id }) => ({ id, volume: null, speed_kph: null, occupancy_pct: null })) } : detector) })) };
  const report = compareAnkengVehicleClasses(model, withoutOutcomes);
  assert.equal(report.entry_front_s_m, 16.5);
  assert.equal(typeof report.vehicle_class_geometry.drop_hold_9_pass, "boolean");
  const [legacyWindow, measuredWindow] = Object.values(report.variants).map(variant => variant.accounting[0]);
  assert.match(measuredWindow.measured_demand_sha256, /^[0-9a-f]{64}$/);
  assert.equal(legacyWindow.measured_demand_sha256, measuredWindow.measured_demand_sha256);
  assert.notEqual(legacyWindow.boundary_sha256, measuredWindow.boundary_sha256);
  for (const window of [legacyWindow, measuredWindow]) {
    const classes = Object.values(window.vehicle_class_accounting);
    for (const key of ["requests", "completed", "on_road_at_end", "queued_at_end"]) {
      assert.equal(classes.reduce((sum, item) => sum + item[key], 0), window[key]);
    }
  }
  assert.equal(legacyWindow.vehicle_class_accounting.L.simulated_type, "car");
  assert.equal(measuredWindow.vehicle_class_accounting.L.simulated_type, "heavy_vehicle");
  assert.equal(measuredWindow.vehicle_class_accounting.T.simulated_type, "articulated_vehicle");
});

test("pairs the predictive zipper with identical April 14 demand at only the lane drop", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250414");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const baseline = createAnkengZipperScenario(model, short, "exclusive-14", 0);
  const alternative = createAnkengZipperScenario(model, short, "predictive-zipper-14", 0);
  assert.deepEqual(baseline.arrivals, alternative.arrivals);
  assert.deepEqual(baseline.map, model.map);
  assert.deepEqual(alternative.map, { ...baseline.map, merge_zones: baseline.map.merge_zones.map(zone =>
    zone.target_lane_id === "ankeng-after-drop-2" ? { ...zone, mode: "predictive_zipper" } : zone) });
  assert.equal(alternative.manifest.generation.merge_mode, "predictive_zipper");
  assert.equal(alternative.manifest.closed_loop.following, undefined);
  assert.equal(baseline.manifest.closed_loop.following, undefined);
  assert.throws(() => createAnkengZipperScenario(model, short, "moving-leader-14", 0), /zipper variant/);
  const report = compareAnkengZipper(model, short);
  assert.equal(report.study, "ankeng-predictive-zipper-comparison-v1");
  assert.equal(report.evaluation_start_at, field.start_at);
  assert.equal(report.warmup_minutes, 4);
  assert.deepEqual(Object.keys(report.variants), ["exclusive-14", "predictive-zipper-14"]);
  const [control, zipper] = Object.values(report.variants);
  assert.equal(zipper.merge_target_lane_id, "ankeng-after-drop-2");
  assert.equal(control.accounting[0].demand_sha256, zipper.accounting[0].demand_sha256);
  assert.equal(control.accounting[0].zipper_pacing_steps, undefined);
  assert(Number.isSafeInteger(zipper.accounting[0].zipper_pacing_steps));
  for (const outcome of Object.values(report.common_sample_scores)) {
    assert.deepEqual(Object.values(outcome.volume).map(row => row.paired_minutes), [1, 1]);
  }
});

test("pairs identical admission trial inputs and rejects an already adapted baseline", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250421");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const control = createAnkengAdmissionScenario(model, short, "exclusive-14", 0);
  const adapted = createAnkengAdmissionScenario(model, short, "adaptive-entry-14", 0);
  assert.deepEqual(control.arrivals, adapted.arrivals);
  assert.deepEqual(control.map, adapted.map);
  assert.equal(control.manifest.closed_loop.admission, undefined);
  assert.equal(adapted.manifest.closed_loop.admission, "adaptive-queued-v1");
  const preconfigured = { ...model, admission: adapted.manifest.closed_loop.admission };
  assert.throws(() => createAnkengAdmissionScenario(preconfigured, short, "exclusive-14", 0), /legacy admission/);
});

test("pairs the geometry-screened hold on identical demand and audits both final-drop footprints", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250414");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const baseline = createAnkengDropHoldScenario(model, short, "exclusive-14", 0);
  const alternative = createAnkengDropHoldScenario(model, short, "geometry-hold-14", 0);
  assert.deepEqual(baseline.arrivals, alternative.arrivals);
  assert.deepEqual(baseline.map, model.map);
  const hold = alternative.map.merge_zones.find(zone => zone.target_lane_id === "ankeng-after-drop-2").hold_distance_m;
  assert(hold >= 8 && hold < 15);
  assert.deepEqual(alternative.map, { ...baseline.map, merge_zones: baseline.map.merge_zones.map(zone =>
    zone.target_lane_id === "ankeng-after-drop-2" ? { ...zone, hold_distance_m: hold } : zone) });
  assert.deepEqual(alternative.manifest.closed_loop, baseline.manifest.closed_loop);
  assert.throws(() => createAnkengDropHoldScenario(model, short, "predictive-zipper-14", 0), /drop hold variant/);

  const report = compareAnkengDropHold(model, short);
  assert.equal(report.study, "ankeng-geometry-drop-hold-comparison-v1");
  assert.equal(report.drop_hold_geometry.recommended_hold_m, hold);
  assert.equal(report.drop_hold_geometry.baseline_hold_m, 15);
  const [control, geometry] = Object.values(report.variants);
  assert.equal(control.accounting[0].demand_sha256, geometry.accounting[0].demand_sha256);
  assert.equal(geometry.hold_distance_m, hold);
  for (const row of [control, geometry]) {
    assert.equal(row.accounting[0].drop_footprints.frames_checked, 3000);
    assert.equal(row.accounting[0].drop_footprints.overlapping_frames, 0);
  }
});

test("scores SUMO reports on the exact exported geometry-hold and mixed-capacity packages", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250414");
  const short = { ...field, minutes: 5, bins: field.bins.slice(0, 5) };
  const sha256 = value => createHash("sha256").update(`${JSON.stringify(value, null, 2)}\n`).digest("hex");
  const { minute_index, label_utc } = field.bins[4];
  const series = model.outcomeIds.map(detector_id => ({ minute_index, label_utc, detector_id, simulated: { volume: 0, speed_kph: null } }));
  const scenarios = [createAnkengDropHoldScenario(model, short, "geometry-hold-14", 0),
    createAnkengCapacityTransferScenario(model, short, "capacity-fixed-14", 0)];
  assert(scenarios[1].arrivals.some(row => row.type === "heavy_vehicle"));
  for (const { manifest, map, arrivals } of scenarios) {
    const external = { recording_id: manifest.source.recording_id, scenario_id: manifest.scenario_id,
      step_ns: manifest.step_ns, warmup_minutes: 4, window: manifest.generation.window, series,
      source_demand_sha256: sha256(arrivals), source_map_sha256: sha256(map) };
    assert.equal(scoreAnkengSumoBaseline(model, short, external).outcomes.downstream.volume.paired_minutes, 1);
    assert.throws(() => scoreAnkengSumoBaseline(model, short, { ...external, source_map_sha256: sha256(model.map) }),
      /expected exported demand and map/);
  }
});

test("scores a SUMO detector report against the field clock and rejects missing or shifted samples", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250414");
  const { manifest, map, arrivals } = createAnkengCapacityScenario(model, field, "exclusive-8", 0);
  const sha256 = value => createHash("sha256").update(`${JSON.stringify(value, null, 2)}\n`).digest("hex");
  const series = field.bins.slice(4).flatMap(({ minute_index, label_utc }) => model.outcomeIds.map(detector_id => ({
    minute_index, label_utc, detector_id, simulated: { volume: 0, speed_kph: null },
  })));
  const external = { recording_id: manifest.source.recording_id, scenario_id: manifest.scenario_id,
    step_ns: manifest.step_ns, warmup_minutes: 4, window: manifest.generation.window, series,
    source_demand_sha256: sha256(arrivals), source_map_sha256: sha256(map) };
  const scores = scoreAnkengSumoBaseline(model, field, external).outcomes;
  assert.equal(scores.downstream.volume.paired_minutes, 47);
  assert.equal(scores.downstream.speed_kph.paired_minutes, 0);
  assert.equal(scores.downstream.volume.mae, scores.downstream.volume.field_mean);
  assert.throws(() => scoreAnkengSumoBaseline(model, field, { ...external, series: series.slice(1) }), /missing SUMO samples/);
  assert.throws(() => scoreAnkengSumoBaseline(model, field, { ...external, source_map_sha256: "another-map" }), /expected exported demand and map/);
  assert.throws(() => scoreAnkengSumoBaseline(model, field, { ...external,
    series: [{ ...series[0], label_utc: series[2].label_utc }, ...series.slice(1)] }), /does not match the field clock/);
});

test("scores both fixed-capacity warmups against the same field minute", async () => {
  const { model, field } = await base("ankeng-vd-holdout-20250414");
  const short = { ...field, minutes: 16, bins: field.bins.slice(0, 16) };
  const sha256 = value => createHash("sha256").update(`${JSON.stringify(value, null, 2)}\n`).digest("hex");
  const { minute_index, label_utc } = field.bins[15];
  const series = model.outcomeIds.map(detector_id => ({ minute_index, label_utc, detector_id, simulated: { volume: 0, speed_kph: null } }));
  for (const warmup of [4, 15]) {
    const { manifest, map, arrivals } = createAnkengCapacityWarmupScenario(model, short, `capacity-warmup-${warmup}`, 0);
    const external = { recording_id: manifest.source.recording_id, scenario_id: manifest.scenario_id,
      step_ns: manifest.step_ns, warmup_minutes: warmup, window: manifest.generation.window, series,
      source_demand_sha256: sha256(arrivals), source_map_sha256: sha256(map) };
    assert.equal(scoreAnkengSumoBaseline(model, short, external).outcomes.downstream.volume.paired_minutes, 1);
    assert.throws(() => scoreAnkengSumoBaseline(model, short, { ...external, warmup_minutes: warmup - 1 }),
      /does not match an Ankeng capacity scenario window/);
  }
});
