import { continuousGreenWindows, groupGreenCrossings, summarizeGreenDischarge } from "./green-discharge-comparison.mjs";
import { requireValid } from "./road-map.mjs";

const SECOND_NS = 1e9;

export function measureAmitSignalDischarge(records, intervals, stepNs, coverage) {
  const windows = continuousGreenWindows(intervals, stepNs);
  const stops = records.filter(row => row.line_id === "stop" && row.signal_state === "green");
  return summarizeGreenDischarge(windows, groupGreenCrossings(stops, windows), coverage);
}

export function quantile(values, fraction) {
  if (!values.length) return null;
  const sorted = values.toSorted((a, b) => a - b);
  const index = (sorted.length - 1) * fraction;
  const lower = Math.floor(index);
  return sorted[lower] + (sorted[Math.ceil(index)] - sorted[lower]) * (index - lower);
}

function headways(curve) {
  return curve.flatMap(({ crossings, elapsed_ns }, index) => {
    const gaps = Array(crossings.total - 1).fill(0);
    if (index) gaps.unshift((elapsed_ns - curve[index - 1].elapsed_ns) / SECOND_NS);
    return gaps;
  });
}

/** Score the same recorded signal cycles against the field and retain missing-side counts. */
export function compareAmitSignalAcceptance(field, model, stepNs) {
  const actualWindows = new Map(model.discharge.windows.map(window => [window.green_start_ns, window]));
  const actualQueues = new Map(model.queue.samples.map(sample => [sample.tick, sample]));
  const fieldQueues = new Map(field.queue.samples.map(sample => [sample.tick, sample]));
  const cycles = [];
  for (const expected of field.discharge.windows) {
    if (!expected.known_onset) continue;
    const actual = actualWindows.get(expected.green_start_ns);
    requireValid(actual?.green_end_ns === expected.green_end_ns && actual.known_onset,
      "Expected matching AMIT signal schedules");
    const queueTick = expected.green_start_ns / stepNs - 1;
    const expectedQueue = fieldQueues.get(queueTick);
    const actualQueue = actualQueues.get(queueTick);
    const fieldQueued = !expectedQueue || expectedQueue.missing ? null :
      expectedQueue.stopped.car + expectedQueue.stopped.motorcycle > 0;
    const complete = expected.coverage === "complete" && actual.coverage === "complete";
    cycles.push({
      green_start_ns: expected.green_start_ns,
      field_queued: fieldQueued,
      field_coverage: expected.coverage,
      model_coverage: actual.coverage,
      field_first_s: expected.curve?.length ? expected.curve[0].elapsed_ns / SECOND_NS : null,
      model_first_s: actual.curve?.length ? actual.curve[0].elapsed_ns / SECOND_NS : null,
      field_headways_s: complete ? headways(expected.curve) : null,
      model_headways_s: complete ? headways(actual.curve) : null,
      field_queue: expectedQueue ?? null,
      model_queue: actualQueue ?? null,
    });
  }
  const observedQueues = cycles.filter(row => row.field_queue && !row.field_queue.missing &&
    row.model_queue && !row.model_queue.missing);
  const tailCycles = observedQueues.filter(row => !row.field_queue.upstream_censored && !row.model_queue.upstream_censored);
  const firstCycles = cycles.filter(row => row.field_queued && row.field_first_s !== null && row.model_first_s !== null);
  const firstErrors = firstCycles.map(row => row.model_first_s - row.field_first_s);
  const headwayCycles = cycles.filter(row => row.field_headways_s?.length && row.model_headways_s?.length);
  const fieldHeadway = quantile(headwayCycles.flatMap(row => row.field_headways_s), 0.5);
  const modelHeadway = quantile(headwayCycles.flatMap(row => row.model_headways_s), 0.5);
  const fieldTail = quantile(tailCycles.map(row => row.field_queue.tail_m), 0.9);
  const modelTail = quantile(tailCycles.map(row => row.model_queue.tail_m), 0.9);
  const firstMae = firstErrors.length ? firstErrors.reduce((sum, value) => sum + Math.abs(value), 0) / firstErrors.length : null;
  const headwayDifference = fieldHeadway === null ? null : Math.abs(modelHeadway - fieldHeadway);
  const tailDifference = fieldTail > 0 ? Math.abs(modelTail - fieldTail) / fieldTail : null;
  const gate = (value, limit) => value === null ? "insufficient_observations" : value <= limit ? "pass" : "fail";
  return {
    first_vehicle: { paired_cycles: firstCycles.length, field_queued_cycles: cycles.filter(row => row.field_queued).length,
      mae_s: firstMae, bias_s: firstErrors.length ? firstErrors.reduce((sum, value) => sum + value, 0) / firstErrors.length : null,
      limit_s: 0.5, status: gate(firstMae, 0.5) },
    green_headway: { paired_cycles: headwayCycles.length,
      field_intervals: headwayCycles.reduce((sum, row) => sum + row.field_headways_s.length, 0),
      model_intervals: headwayCycles.reduce((sum, row) => sum + row.model_headways_s.length, 0),
      field_median_s: fieldHeadway, model_median_s: modelHeadway, absolute_difference_s: headwayDifference,
      limit_s: 0.3, status: gate(headwayDifference, 0.3) },
    queue_tail: { observed_cycles: observedQueues.length, paired_uncensored_cycles: tailCycles.length,
      field_p90_m: fieldTail, model_p90_m: modelTail, relative_difference: tailDifference,
      limit_fraction: 0.2, status: gate(tailDifference, 0.2) },
    cycles,
  };
}

export function compareAmitFirstVehicleTrials(standalone, hybrid) {
  const reference = new Map(standalone.cycles.map(row => [row.green_start_ns, row]));
  const paired = [];
  for (const row of hybrid.cycles) {
    const prior = reference.get(row.green_start_ns);
    requireValid(prior && prior.field_queued === row.field_queued && prior.field_first_s === row.field_first_s,
      "Expected identical field cycles in both AMIT trials");
    if (!row.field_queued || row.field_first_s === null || row.model_first_s === null || prior.model_first_s === null) continue;
    paired.push({ green_start_ns: row.green_start_ns, sumo_error_s: Math.abs(prior.model_first_s - row.field_first_s),
      hybrid_error_s: Math.abs(row.model_first_s - row.field_first_s) });
  }
  const mean = values => values.reduce((sum, value) => sum + value, 0) / values.length;
  const errors = paired.map(row => row.sumo_error_s - row.hybrid_error_s);
  const intervals = {};
  for (const block of [1, 2, 3]) {
    if (errors.length < 2 * block) continue;
    let random = 42;
    const samples = Array.from({ length: 10_000 }, () => {
      const values = [];
      while (values.length < errors.length) {
        random = (Math.imul(1664525, random) + 1013904223) >>> 0;
        const start = Math.floor(random / 2 ** 32 * (errors.length - block + 1));
        const length = Math.min(block, errors.length - values.length);
        values.push(...errors.slice(start, start + length));
      }
      return mean(values);
    });
    intervals[block] = [quantile(samples, 0.025), quantile(samples, 0.975)];
  }
  return { paired_cycles: paired.length, sumo_minus_hybrid_mae_s: errors.length ? mean(errors) : null,
    interval_95_by_block_cycles: intervals, cycles: paired };
}
