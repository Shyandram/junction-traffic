import { intervalAt, redSignalWindows } from "./signal-timeline.mjs";

const phases = ["green", "yellow", "red", "unknown"];
const types = ["car", "motorcycle"];
const seconds = nanoseconds => nanoseconds / 1e9;

function percentiles(samples) {
  if (!samples.length) return { p50_s: null, p90_s: null };
  samples.sort((a, b) => a - b);
  const at = fraction => {
    const index = (samples.length - 1) * fraction;
    const left = Math.floor(index);
    return samples[left] + (samples[Math.ceil(index)] - samples[left]) * (index - left);
  };
  return { p50_s: at(0.5), p90_s: at(0.9) };
}

function timing(samples, total) {
  return { completed: samples.length, unobserved_end: total - samples.length, ...percentiles(samples) };
}

function greenWindows(signalIntervals) {
  const windows = [];
  for (const { tick, until_tick, state } of signalIntervals) {
    if (state !== "green") continue;
    const last = windows.at(-1);
    if (last?.until_tick === tick) last.until_tick = until_tick;
    else windows.push({ tick, until_tick });
  }
  return windows;
}

function sameGreenPassages(records, signalIntervals, stepNs) {
  const windows = greenWindows(signalIntervals);
  const pairs = Object.fromEntries(types.flatMap(first => types.map(next => [`${first}_to_${next}`, []])));
  const groups = [];
  let phase = 0;
  for (const row of records) {
    if (row.line_id !== "stop" || row.signal_state !== "green" || !types.includes(row.type)) continue;
    while (windows[phase]?.until_tick * stepNs <= row.time_ns) phase++;
    const interval = windows[phase];
    if (!interval || interval.tick * stepNs > row.time_ns) continue;
    const previous = groups.at(-1);
    if (previous?.time === row.time_ns) previous.types.push(row.type);
    else groups.push({ phase, time: row.time_ns, types: [row.type] });
  }
  let unassigned_adjacent_pairs = 0;
  for (let index = 1; index < groups.length; index++) {
    const previous = groups[index - 1];
    const next = groups[index];
    if (previous.phase !== next.phase) continue;
    if (previous.types.length !== 1 || next.types.length !== 1) {
      unassigned_adjacent_pairs++;
      continue;
    }
    pairs[`${previous.types[0]}_to_${next.types[0]}`].push(seconds(next.time - previous.time));
  }
  return { simultaneous_groups: groups.filter(group => group.types.length > 1).length, unassigned_adjacent_pairs,
    headway_by_pair: Object.fromEntries(Object.entries(pairs).map(([key, samples]) =>
      [key, { count: samples.length, ...percentiles(samples) }])) };
}

function stopSignalTiming(records, signalIntervals, stepNs) {
  const windows = redSignalWindows(signalIntervals);

  const byType = Object.fromEntries(types.map(type => [type, { observed_stop_passages: 0,
    phases: Object.fromEntries(phases.map(phase => [phase, 0])),
    red_after_onset: { under_1_s: 0, from_1_to_under_3_s: 0, at_least_3_s: 0, unobserved_onset: 0, interval_unmatched: 0 },
  }]));
  for (const row of records) {
    if (row.line_id !== "stop" || !types.includes(row.type)) continue;
    const metrics = byType[row.type];
    metrics.observed_stop_passages++;
    const phase = phases.includes(row.signal_state) ? row.signal_state : "unknown";
    metrics.phases[phase]++;
    if (phase !== "red") continue;
    const window = intervalAt(windows, row.time_ns / stepNs);
    const timing = metrics.red_after_onset;
    if (!window) timing.interval_unmatched++;
    else if (!window.knownOnset) timing.unobserved_onset++;
    else {
      const elapsed = seconds(row.time_ns - window.tick * stepNs);
      if (elapsed < 1) timing.under_1_s++;
      else if (elapsed < 3) timing.from_1_to_under_3_s++;
      else timing.at_least_3_s++;
    }
  }
  return byType;
}

/** Measure timing stages for vehicles with an observed entry and headways for consecutive observed through passages. */
export function summarizeAmitPhaseDiagnostics(records, signalIntervals, stepNs, fieldEntryPhases) {
  const buckets = Object.fromEntries(phases.map(phase => [phase, Object.fromEntries(types.map(type =>
    [type, { entries: 0, toStop: [], toExit: [], exit_without_ordered_stop: 0 }]))]));
  const crossings = new Map();
  for (const passage of records) {
    if (!types.includes(passage.type)) continue;
    let trip = crossings.get(passage.agent_id);
    if (!trip) crossings.set(passage.agent_id, trip = {});
    trip[passage.line_id] = passage;
  }
  for (const { entry, stop, exit } of crossings.values()) {
    if (!entry) continue;
    const state = fieldEntryPhases ? fieldEntryPhases.get(entry.agent_id) : entry.signal_state;
    const phase = phases.includes(state) ? state : "unknown";
    const bucket = buckets[phase][entry.type];
    bucket.entries++;
    const validStop = stop?.time_ns >= entry.time_ns;
    if (validStop) bucket.toStop.push(seconds(stop.time_ns - entry.time_ns));
    if (exit?.time_ns >= entry.time_ns) {
      if (validStop && exit.time_ns >= stop.time_ns) bucket.toExit.push(seconds(exit.time_ns - stop.time_ns));
      else bucket.exit_without_ordered_stop++;
    }
  }
  const by_arrival_phase = Object.fromEntries(phases.map(phase => [phase,
    Object.fromEntries(types.map(type => {
      const { entries, toStop, toExit, exit_without_ordered_stop } = buckets[phase][type];
      return [type, { entries, exit_without_ordered_stop, entry_to_stop: timing(toStop, entries),
        stop_to_exit: timing(toExit, toStop.length) }];
    }))]));
  return { by_arrival_phase, same_green_passages: sameGreenPassages(records, signalIntervals, stepNs),
    stop_signal_timing: stopSignalTiming(records, signalIntervals, stepNs) };
}
