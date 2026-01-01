import { join } from "node:path";
import { parseArgs } from "node:util";

import { loadA05Crosswalk } from "./amit-a05-crosswalk.mjs";
import { extractA05RiderChannelClip, studyA05CrosswalkTraffic } from "./amit-crosswalk-traffic.mjs";
import { fitRiderChannelChoice } from "./rider-channel-choice.mjs";
import { requireValid } from "./road-map.mjs";

const TRAINING = ["A05-01", "A05-02"];
const HOLDOUT = ["A05-03", "A05-04"];
const SEEDS = [0x243f6a88, 0x85a308d3, 0x13198a2e, 0x03707344];

function parallelSummary(report, nominalLane) {
  const row = report.by_lane.find(({ lane_index }) => lane_index === nominalLane);
  return { sampled_frames: report.frames_observed, riders_sampled: row?.eligible_motorcycle_samples ?? 0,
    parallel_frames: row?.parallel_frames ?? 0, parallel_pair_frames: row?.parallel_pair_frames ?? 0,
    distinct_pairs: row?.distinct_pairs ?? 0 };
}

function encounters({ shared_frames, distinct_pairs, distinct_near_pairs, distinct_body_overlap_pairs }) {
  return { shared_frames, distinct_pairs, distinct_near_pairs, distinct_body_overlap_pairs };
}

function simulationSummary(outcome, parallel, lane) {
  return { ...encounters(outcome), parallel_riders: parallelSummary(parallel, lane), completed: outcome.completed,
    pending_at_end: outcome.pending_at_end, active_at_end: outcome.active_at_end,
    motor_body_overlap_frames_all_ticks: outcome.motor_body_overlap_frames_all_ticks };
}

async function evaluate(prefix, profile) {
  const { recording, geometry, labels, stations } = await loadA05Crosswalk(prefix);
  const { report } = await studyA05CrosswalkTraffic(recording, geometry, labels, stations, { riderChoice: { profile, seeds: SEEDS } });
  const { sublane_comparison: fixed, generated_rider_choice: generated } = report;
  const { nominal_lane_index: lane } = generated;
  const timing = generated.vehicle_center_entry.split_lane_motorcycle;
  const timingFor = name => timing?.[name] ?? null;
  return {
    source: report.source, demand_sha256: generated.input_sha256, requests: report.requests,
    vehicle_coverage: report.vehicle_coverage, pedestrian_coverage: report.pedestrian_coverage,
    nominal_lane_index: lane, channel_geometry: fixed.geometry,
    eligible_motorcycle_requests: timing?.trips ?? 0,
    matched_motorcycle_center_entries_all_model_arms: timing?.matched_center_entries_all_arms ?? 0,
    absent_field_motorcycle_center_entries: timing?.absent_field_center_entries ?? 0,
    field: { ...encounters(report.field_matched), parallel_riders: parallelSummary(fixed.same_lane_parallel_riders.field, lane) },
    aligned: { ...simulationSummary(fixed.aligned, fixed.same_lane_parallel_riders.aligned, lane), vehicle_center_entry: timingFor("aligned") },
    observed_split: { ...simulationSummary(fixed.split, fixed.same_lane_parallel_riders.split, lane),
      secondary_requests: fixed.requests_by_split_approach[`motor-${lane}-rider:in`] ?? 0, vehicle_center_entry: timingFor("observed_split") },
    generated: generated.arms.map(({ name, mode, seed, secondary_requests, assignment_sha256, outcome, same_lane_parallel_riders }) =>
      ({ mode, seed, secondary_requests, assignment_sha256, ...simulationSummary(outcome, same_lane_parallel_riders, lane),
        vehicle_center_entry: timingFor(name) })),
  };
}

try {
  const { positionals, values } = parseArgs({ allowPositionals: true, options: { holdout: { type: "string" } } });
  requireValid(positionals.length === 1 && (values.holdout === undefined || HOLDOUT.includes(values.holdout)),
    "Usage: node research/amit-crosswalk-generated-cli.mjs A05_DIRECTORY [--holdout A05-03|A05-04]");
  const [directory] = positionals;
  const clips = await Promise.all(TRAINING.map(async id => {
    const { recording, geometry, stations } = await loadA05Crosswalk(join(directory, id));
    return extractA05RiderChannelClip(recording, geometry, stations);
  }));
  const profile = fitRiderChannelChoice(clips);
  const holdout = [];
  const holdoutIds = values.holdout === undefined ? HOLDOUT : [values.holdout];
  for (const id of holdoutIds) holdout.push(await evaluate(join(directory, id), profile));
  console.log(JSON.stringify({ method: "amit-a05-generated-rider-choice-v1", seeds: SEEDS,
    training: clips.map(({ recording_id, step_ns, requests }) => ({ recording_id, step_ns, requests: requests.length,
      motorcycles: requests.filter(row => row.type === "motorcycle").length,
      secondary: requests.filter(row => row.rider_channel === true).length })), profile, holdout }, null, 2));
} catch (error) {
  console.error(error.message);
  process.exitCode = 1;
}
