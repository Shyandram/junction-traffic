import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

test("parallel AMIT comparison routes the same upstream requests with explicit bands and accounts for outside arrivals", async t => {
  const { compareAmitParallelThrough } = await import("./amit-calibration.mjs");
  const directory = await mkdtemp(join(tmpdir(), "junction-amit-parallel-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const prefix = join(directory, "A04-01");
  const rows = ["Timestep,Frame,Vehicle ID,Front X,Front Y,Rear X,Rear Y,Length,Width,Speed,Acceleration,intersection in,intersection out,class"];
  for (let frame = 1; frame <= 145; frame++) {
    const time = (frame * 0.1001001).toFixed(2);
    const x = (frame - 1) * 0.6006006;
    rows.push(`${time},${frame},1,${x.toFixed(3)},0.5,${(x - 4.5).toFixed(3)},0.5,4.5,1.85,6,0,AI,CO,c`);
    rows.push(`${time},${frame},2,${x.toFixed(3)},7.5,${(x - 1.9).toFixed(3)},7.5,1.9,0.7,6,0,AI,CO,m`);
    const turnX = Math.min(x, 24);
    const turnY = 5 + Math.max(0, x - 24);
    rows.push(`${time},${frame},3,${turnX.toFixed(3)},${turnY.toFixed(3)},${(turnX - 4.5).toFixed(3)},${turnY.toFixed(3)},4.5,1.85,4,0,AI,DO,c`);
  }
  await Promise.all([
    writeFile(`${prefix}_TRJ.csv`, rows.join("\n") + "\n"),
    writeFile(`${prefix}_linemarking.csv`, "stopline,,,,\nDirection,X1,Y1,X2,Y2\nA,15,0,15,10\n,,,,\nexitline,,,,\nDirection,X1,Y1,X2,Y2\nC,32,10,32,0\nD,20,14,28,14\n"),
    writeFile(`${prefix}_signal.csv`, "Timestep,Duration,AT,AR\n0,14.5,g,g\n"),
  ]);
  const { report, firstParallelScenario } = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1], release: "synthetic", queueAudit: true,
    dividersByRecording: { "A04-01": { meters_per_pixel: 1, line_px: [[0, 5], [12, 5]] } },
  });
  const [clip] = report.clips;
  assert.equal(clip.reference_request_sha256, clip.parallel_request_sha256);
  assert.deepEqual(clip.field.by_type.car.counts, { entry: 1, stop: 1, exit: 1 });
  assert.deepEqual(clip.measured_bands.outside_entry_by_type, { car: 1, motorcycle: 0 });
  assert.equal(clip.measured_bands.paired_entry_exit_by_type.car.outside_band, 1);
  assert.equal(clip.measured_bands.paired_entry_exit_by_type.motorcycle.same_band, 1);
  assert.deepEqual(clip.parallel.boundary_demand, { car: 1, motorcycle: 1 });
  assert.deepEqual(clip.field_queue_audit.samples, []);
  assert.deepEqual(clip.parallel.queue_audit.pending_vehicle_seconds, { car: 0, motorcycle: 0 });
  assert.equal(clip.parallel.band_observations.paired_entry_exit_by_type.car.same_band, 1);
  assert.equal(clip.parallel.footprints.unique_vehicle_pairs, 0);
  assert.deepEqual(clip.divider_survey.shared_line_m, [[3, -5, 0], [12, -5, 0]]);
  assert.equal(clip.field_shared_divider_crossings.by_type.motorcycle.eligible_tracks, 1);
  assert.equal(clip.reference.shared_divider_crossings.by_type.motorcycle.eligible_tracks, 0);
  assert.equal(clip.parallel.shared_divider_crossings.by_type.motorcycle.eligible_tracks, 1);
  assert.equal(clip.parallel.shared_divider_crossings.by_type.motorcycle.crossings, 0);
  assert.equal(firstParallelScenario.arrivals[0].tick, firstParallelScenario.arrivals[1].tick);
  assert.notEqual(firstParallelScenario.arrivals[0].start_lane_id, firstParallelScenario.arrivals[1].start_lane_id);

  await assert.rejects(compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1], rightTurnObservedExit: true,
  }), /observed right turn exit requires.*training/i);

  const rightTurnOptions = { movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0, 1], exitBreaks: [0, 1], sharedRightExit: "D", rightTurnSpeedTraining: "A04-01", rightTurnTypedConflicts: true };
  const centered = await compareAmitParallelThrough([prefix], rightTurnOptions);
  assert.equal(centered.report.clips[0].shared_right_turn.typed_path_conflicts.exit_geometry, "marking_midpoint");
  assert.equal(centered.report.clips[0].shared_right_turn.typed_path_conflicts.identical_routed_requests, true);
  assert(centered.firstParallelScenario.map.path_conflicts.every(row => row.vehicle_types));
  assert.deepEqual(centered.firstParallelScenario.map.movements.at(-1).path_m.at(-1), [24, -14, 0]);
  const both = await compareAmitParallelThrough([prefix], { ...rightTurnOptions, rightTurnObservedExit: true });
  assert.deepEqual(both.report.clips[0].shared_right_turn.centered_typed_path_conflicts, centered.report.clips[0].shared_right_turn.typed_path_conflicts);
  assert.equal(both.report.clips[0].shared_right_turn.typed_path_conflicts.exit_geometry, "fitted_fraction");

  const extended = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    brakingAudit: true,
    leaderHeadwayS: 0.5,
    entryBreaks: [0.2, 0.55, 1], stopBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1],
    dividersByRecording: { "A04-01": { meters_per_pixel: 1, line_px: [[0, 5], [12, 5]],
      upstream_gate_px: [[1, 0], [1, 10]] } },
  });
  const [extendedClip] = extended.report.clips;
  assert.deepEqual(extendedClip.divider_survey.shared_line_m, [[1, -5, 0], [12, -5, 0]]);
  assert.deepEqual(extendedClip.bands.entryBreaks, [0, 0.5, 1]);
  assert.equal(extendedClip.reference_request_sha256, extendedClip.parallel_request_sha256);
  assert.equal(extendedClip.braking_audit.request_sha256, extendedClip.parallel_request_sha256);
  assert.equal(extendedClip.braking_audit.headway_trial.headway_s, 0.5);
  assert.equal(extendedClip.braking_audit.headway_trial.safety.cross_route_overlapping_pairs, 0);
  assert.deepEqual(extendedClip.braking_audit.window.upstream_line_m, [[1, 0, 0], [1, -10, 0]]);
  for (const arm of ["field", "default_following", "leader_braking"]) {
    assert.equal(extendedClip.braking_audit[arm].observed_actor_count, 2);
    const result = extendedClip.braking_audit[arm].totals;
    assert.equal(result.at_risk_pair_seconds, 0);
    assert.equal(result.slowed_fraction_among_resolved, null);
  }
  assert.deepEqual(extended.firstParallelScenario.manifest.closed_loop.study.monitoring.upstream.line_m, [[1, 0, 0], [1, -10, 0]]);

  const crossing = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0.2, 0.55, 1], stopBreaks: [0, 0.5, 1], exitBreaks: [0, 0.5, 1],
    dividersByRecording: { "A04-01": { meters_per_pixel: 1, line_px: [[0, 5], [12, 5]],
      upstream_gate_px: [[1, 0], [1, 10]] } },
    motorcycleCrossing: { willingness_probability: 1, seed: 37, minimum_closing_speed_mps: 1, commitment_policy: "compact-keep-clear-v1",
      maximum_lateral_speed_mps: 1.8, pace_lateral_entry: true },
  });
  const [crossingClip] = crossing.report.clips;
  assert.equal(crossingClip.motorcycle_crossing.identical_routed_requests, true);
  assert.equal(crossingClip.motorcycle_crossing.shared_divider_crossings.by_type.motorcycle.crossings, 0);
  assert.deepEqual(crossing.firstParallelScenario.map.lane_change_zones.map(zone => zone.source_lane_id), ["approach:1", "approach:2"]);
  assert(crossing.firstParallelScenario.map.lane_change_zones.every(zone => zone.minimum_closing_speed_mps === 1));
  assert(crossing.firstParallelScenario.map.lane_change_zones.every(zone => zone.commitment_policy === "compact-keep-clear-v1"));
  assert(crossing.firstParallelScenario.map.lane_change_zones.every(zone => zone.maximum_lateral_speed_mps === 1.8));
  assert(crossing.firstParallelScenario.map.lane_change_zones.every(zone => zone.pace_lateral_entry === true));
  assert.deepEqual(crossing.firstParallelScenario.arrivals.filter(a => a.type === "motorcycle").map(a => a.destination_group_id), ["through-exit"]);

  const split = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1], release: "synthetic", splitOuterMotorcycle: true,
  });
  const [comparison] = split.report.clips;
  assert.equal(comparison.reference_channels.length, 2);
  assert.deepEqual(comparison.channels.map(channel => channel.allowed_types), [["car", "motorcycle"], ["motorcycle"], ["motorcycle"]]);
  assert.equal(comparison.reference_request_sha256, comparison.parallel_request_sha256);
  assert.deepEqual(comparison.measured_bands.passages_by_gate, clip.measured_bands.passages_by_gate);
  assert.equal(split.firstParallelScenario.map.movements.length, 3);

  const response = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1], splitOuterMotorcycle: true,
    queueStartResponse: { mode: "signal_head", seed: 4, distance_m: 12, by_type_s: { motorcycle: [1, 2] } },
    redEntryBehavior: { seed: 42, min_red_s: 3, clear_s: 0.5, approach_m: 12, willingness_by_type: { motorcycle: 0.33 } },
  });
  const [responseClip] = response.report.clips;
  assert.deepEqual(responseClip.reference_channels, responseClip.channels);
  assert.equal(responseClip.identical_routed_requests, true);
  assert.deepEqual(responseClip.reference.simulation, responseClip.parallel.simulation);
  const paired = responseClip.red_exposure_pairs;
  assert.deepEqual(paired.compliant, paired.candidate);
  assert.equal(paired.candidate.by_type.motorcycle.exposure.neither_recorded, 1);
  assert.equal(paired.candidate.by_type.motorcycle.same_window.field_rate_bounds, null);
  assert.equal(responseClip.parallel.simulation_diagnostics.queue_start_events, 0);
  assert.equal(response.firstParallelScenario.manifest.closed_loop.queue_start_response.mode, "signal_head");

  const twoLaneResponse = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 }, queueAudit: true, adaptiveEntryAudit: true,
    entryBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1],
    queueStartResponse: { mode: "signal_head", seed: 4, distance_m: 12, by_type_s: { motorcycle: [1, 2] } },
  });
  const [twoLaneClip] = twoLaneResponse.report.clips;
  assert.deepEqual(twoLaneResponse.firstParallelScenario.map.movements, firstParallelScenario.map.movements);
  assert.deepEqual(twoLaneResponse.firstParallelScenario.arrivals, firstParallelScenario.arrivals);
  assert.deepEqual(twoLaneClip.reference_channels, twoLaneClip.channels);
  assert.deepEqual(twoLaneClip.reference_from_request, twoLaneClip.parallel_from_request);
  assert.deepEqual(twoLaneClip.field_motorcycle_discharge.first_motorcycle_passage_by_green.windows, []);
  const rolling = twoLaneClip.adaptive_entry_audit;
  assert.equal(rolling.admission_model, "adaptive-queued-v1");
  assert.equal(rolling.identical_routed_requests, true);
  assert.deepEqual(rolling.adaptive.from_request, twoLaneClip.parallel_from_request);
  assert.deepEqual(rolling.adaptive.admission.by_type.motorcycle, rolling.reference_admission.by_type.motorcycle);

  const combinedAudit = await compareAmitParallelThrough([prefix], {
    movement: { approach: "A", exit: "C" }, speeds: { car: 13, motorcycle: 14 },
    entryBreaks: [0.2, 0.55, 1], exitBreaks: [0, 0.5, 1], brakingAudit: true, adaptiveEntryAudit: true,
  });
  assert.equal(combinedAudit.report.clips[0].adaptive_entry_audit, undefined);
  assert.equal(combinedAudit.report.clips[0].braking_audit.adaptive_entry_trial.admission_model, "adaptive-queued-v1");
});
