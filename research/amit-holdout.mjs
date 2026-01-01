import { isId, requireValid } from "./road-map.mjs";

const SECOND_NS = 1e9;
const TYPES = ["car", "motorcycle"];
const LINES = ["entry", "stop", "exit"];
const TARGETS = ["stop", "exit"];

function byType(create) {
  return Object.fromEntries(TYPES.map(type => [type, create(type)]));
}

function accumulator() {
  return {
    counts: { entry: 0, stop: 0, exit: 0 }, durations: { stop: [], exit: [] },
    target_without_earlier_entry: { stop: 0, exit: 0 },
  };
}

function quantile(sorted, fraction) {
  const position = (sorted.length - 1) * fraction;
  const index = Math.floor(position);
  return sorted[index] + (sorted[Math.ceil(position)] - sorted[index]) * (position - index);
}

function describeTiming(samples, entries) {
  const completed = samples.length;
  const right_censored = entries - completed;
  if (!completed) return { completed, right_censored, mean_s: null, p50_s: null, p90_s: null };
  samples.sort((a, b) => a - b);
  return {
    completed, right_censored,
    mean_s: samples.reduce((sum, sample) => sum + sample, 0) / completed,
    p50_s: quantile(samples, 0.5), p90_s: quantile(samples, 0.9),
  };
}

function describeBucket(bucket) {
  const { counts, durations, target_without_earlier_entry } = bucket;
  return {
    counts, target_without_earlier_entry,
    entry_to_stop: describeTiming(durations.stop, counts.entry),
    entry_to_exit: describeTiming(durations.exit, counts.entry),
  };
}

export function summarizeAmitPassages(records, stepNs, durationTicks, { bin_s = 120 } = {}) {
  const end = stepNs * durationTicks;
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0 && Number.isSafeInteger(durationTicks) && durationTicks > 0 &&
    Number.isSafeInteger(end), "Invalid AMIT observation clock");
  const binNs = Math.round(bin_s * SECOND_NS);
  requireValid(Number.isFinite(bin_s) && Number.isSafeInteger(binNs) && binNs > 0, "Invalid AMIT passage window size");
  const count = Math.ceil(end / binNs);
  requireValid(count <= 100_000, "AMIT observation requires too many passage windows");
  requireValid(Array.isArray(records), "Expected AMIT passage records");

  const overall = byType(accumulator);
  const bins = Array.from({ length: count }, () => byType(accumulator));
  // Interior bins are half-open. A passage exactly at the terminal observation belongs to the final bin.
  const binOf = time => bins[Math.min(Math.floor(time / binNs), count - 1)];
  const agents = new Map();
  let excluded_type_records = 0;
  for (const record of records) {
    const { line_id: line, agent_id: id, type, tick, time_ns: time } = record;
    requireValid(isId(id) && isId(type), "AMIT passage requires an agent ID and type");
    requireValid(LINES.includes(line), `Unknown AMIT passage line: ${line}`);
    requireValid(Number.isFinite(tick) && tick >= 0 && tick <= durationTicks &&
      Number.isSafeInteger(time) && time >= 0 && time <= end, `AMIT passage outside observation window: ${id}`);
    if (!Object.hasOwn(overall, type)) {
      excluded_type_records++;
      continue;
    }
    if (!agents.has(id)) agents.set(id, { type, crossings: new Map() });
    const agent = agents.get(id);
    requireValid(agent.type === type, `Conflicting AMIT passage types for ${id}`);
    requireValid(!agent.crossings.has(line), `Duplicate AMIT passage for ${id} at ${line}`);
    agent.crossings.set(line, time);
    overall[type].counts[line]++;
    binOf(time)[type].counts[line]++;
  }

  for (const { type, crossings } of agents.values()) {
    const entry = crossings.get("entry");
    for (const line of TARGETS) {
      const target = crossings.get(line);
      if (target === undefined) continue;
      if (entry === undefined || target < entry) {
        overall[type].target_without_earlier_entry[line]++;
        binOf(target)[type].target_without_earlier_entry[line]++;
      } else {
        const duration = (target - entry) / SECOND_NS;
        overall[type].durations[line].push(duration);
        binOf(entry)[type].durations[line].push(duration);
      }
    }
  }

  return {
    step_ns: stepNs, duration_ticks: durationTicks, duration_s: end / SECOND_NS, bin_s: binNs / SECOND_NS,
    excluded_type_records, by_type: byType(type => describeBucket(overall[type])),
    windows: bins.map((bucket, index) => ({
      start_s: index * binNs / SECOND_NS, end_s: Math.min((index + 1) * binNs, end) / SECOND_NS,
      by_type: byType(type => describeBucket(bucket[type])),
    })),
  };
}

/** Use the observed boundary schedule as the start time, including any simulated admission wait. */
export function summarizeAmitRequestedPassages(records, arrivals, stepNs, durationTicks) {
  const entries = new Map(arrivals.map(({ id, type, tick }) => [id,
    { line_id: "entry", agent_id: id, type, tick, time_ns: tick * stepNs }]));
  requireValid(entries.size === arrivals.length, "Expected distinct AMIT requests");
  const targets = records.filter(record => record.line_id !== "entry");
  requireValid(targets.every(record => {
    const request = entries.get(record.agent_id);
    return request?.type === record.type && request.time_ns <= record.time_ns;
  }), "AMIT passage has no matching prior request");
  return summarizeAmitPassages([...entries.values(), ...targets], stepNs, durationTicks);
}

function compareCount(field, sim) {
  return { field, sim, difference: sim - field };
}

function completionFraction({ completed, right_censored }) {
  const entries = completed + right_censored;
  return entries ? completed / entries : null;
}

function compareTiming(field, sim) {
  const error = key => field[key] === null || sim[key] === null ? null : sim[key] - field[key];
  const fieldFraction = completionFraction(field);
  const simFraction = completionFraction(sim);
  return {
    field_completed: field.completed, sim_completed: sim.completed,
    field_right_censored: field.right_censored, sim_right_censored: sim.right_censored,
    field_completion_fraction: fieldFraction, sim_completion_fraction: simFraction,
    completion_fraction_error: fieldFraction === null || simFraction === null ? null : simFraction - fieldFraction,
    mean_error_s: error("mean_s"), p50_error_s: error("p50_s"), p90_error_s: error("p90_s"),
  };
}

function compareType(field, sim) {
  return {
    counts: Object.fromEntries(LINES.map(line => [line, compareCount(field.counts[line], sim.counts[line])])),
    target_without_earlier_entry: Object.fromEntries(TARGETS.map(line =>
      [line, compareCount(field.target_without_earlier_entry[line], sim.target_without_earlier_entry[line])])),
    entry_to_stop: compareTiming(field.entry_to_stop, sim.entry_to_stop),
    entry_to_exit: compareTiming(field.entry_to_exit, sim.entry_to_exit),
  };
}

function losses(field, comparison, windowErrors) {
  const { entry, stop, exit } = field.counts;
  const count_loss = windowErrors / Math.max(1, 2 * entry, stop + exit);
  const timing = comparison.entry_to_exit;
  const fieldTiming = field.entry_to_exit;
  // A candidate cannot improve fit simply by eliminating all simulated travel samples.
  let travel_loss = null;
  if (fieldTiming.completed) {
    travel_loss = timing.sim_completed ? (Math.abs(timing.p50_error_s) / Math.max(1, fieldTiming.p50_s) +
      Math.abs(timing.p90_error_s) / Math.max(1, fieldTiming.p90_s)) / 2 : 1;
  }
  const coverage_loss = timing.field_completion_fraction === null ? null :
    Math.abs((timing.sim_completion_fraction ?? 0) - timing.field_completion_fraction);
  return { count_loss, travel_loss, coverage_loss, total: count_loss + (travel_loss ?? 0) + (coverage_loss ?? 0) };
}

/** Compare the same observation interval with entry demand tracked as exposure. */
export function compareAmitPassages(field, sim) {
  requireValid(field.step_ns === sim.step_ns && field.duration_ticks === sim.duration_ticks &&
    field.bin_s === sim.bin_s && field.windows.length === sim.windows.length, "AMIT passage windows must share the same observation clock");
  const windows = field.windows.map((observed, index) => {
    const trial = sim.windows[index];
    requireValid(observed.start_s === trial.start_s && observed.end_s === trial.end_s, "AMIT passage window bounds do not match");
    return {
      start_s: observed.start_s, end_s: observed.end_s,
      by_type: byType(type => compareType(observed.by_type[type], trial.by_type[type])),
    };
  });
  const by_type = byType(type => {
    const reference = field.by_type[type];
    const comparison = compareType(reference, sim.by_type[type]);
    const windowErrors = windows.reduce((sum, window) => sum + TARGETS.reduce((windowSum, line) =>
      windowSum + Math.abs(window.by_type[type].counts[line].difference), 0), 0);
    return { ...comparison, loss: losses(reference, comparison, windowErrors) };
  });
  const score = TYPES.reduce((sum, type) => sum + by_type[type].loss.total, 0) / TYPES.length;
  return { score, score_method: "window-throughput-travel-and-coverage-v1", duration_s: field.duration_s, by_type, windows };
}
