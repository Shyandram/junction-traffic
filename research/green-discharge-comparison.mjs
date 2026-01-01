import { isId, requireValid } from "./road-map.mjs";

const METHOD = "green-cumulative-discharge-v1";
const CLASSES = ["total", "car", "motorcycle", "other"];
const zero = () => ({ total: 0, car: 0, motorcycle: 0, other: 0 });
const nonnegativeInteger = value => Number.isSafeInteger(value) && value >= 0;

export function continuousGreenWindows(intervals, stepNs) {
  requireValid(Array.isArray(intervals) && Number.isSafeInteger(stepNs) && stepNs > 0,
    "Expected the stop line's selected signal intervals and a positive step");
  const windows = [];
  let previousEnd = 0;
  let previousState;
  for (const row of intervals) {
    const { tick, until_tick, state } = row ?? {};
    requireValid(Number.isSafeInteger(tick) && Number.isSafeInteger(until_tick) && tick >= previousEnd &&
      until_tick > tick && Number.isSafeInteger(until_tick * stepNs), "Expected ordered discharge signal intervals");
    const knownOnset = previousEnd === tick && (previousState === "red" || previousState === "yellow");
    previousEnd = until_tick;
    previousState = state;
    if (state !== "green") continue;
    const start = tick * stepNs;
    const end = until_tick * stepNs;
    if (windows.at(-1)?.end === start) windows.at(-1).end = end;
    else windows.push({ start, end, knownOnset });
  }
  return windows;
}

/** Group selected stop-line crossing records without imposing an order on tied times. */
export function groupGreenCrossings(records, windows) {
  const sorted = records.toSorted((a, b) => a.time_ns - b.time_ns);
  const groups = [];
  let phase = 0;
  for (const row of sorted) {
    requireValid(nonnegativeInteger(row.time_ns) && isId(row.agent_id), "Invalid discharge crossing");
    while (windows[phase]?.end <= row.time_ns) phase++;
    if (!(windows[phase]?.start <= row.time_ns)) continue;
    const previous = groups.at(-1);
    if (previous?.time === row.time_ns) previous.crossings.push(row);
    else groups.push({ phase, time: row.time_ns, crossings: [row] });
  }
  return groups;
}

function normalizedCoverage(coverage) {
  requireValid(Array.isArray(coverage), "Expected explicit discharge observation coverage");
  const intervals = [];
  for (const { start_ns: start, end_ns: end } of coverage) {
    const previous = intervals.at(-1);
    requireValid(nonnegativeInteger(start) && nonnegativeInteger(end) && end > start &&
      (!previous || start >= previous.end), "Expected sorted, nonoverlapping discharge observation intervals");
    if (previous?.end === start) previous.end = end;
    else intervals.push({ start, end });
  }
  return intervals;
}

function countCrossings(crossings) {
  const count = zero();
  for (const { type } of crossings) {
    count.total++;
    count[type === "car" || type === "motorcycle" ? type : "other"]++;
  }
  return count;
}

const combinedCounts = (left, right, combine) => Object.fromEntries(CLASSES.map(type => [type, combine(left[type], right[type])]));
const addCounts = (left, right) => combinedCounts(left, right, (a, b) => a + b);
const difference = (reference, candidate) => combinedCounts(reference, candidate, (a, b) => b - a);

function windowDischarge(window, groups, coverage) {
  const { start, end, knownOnset } = window;
  const covered = coverage.filter(interval => interval.start < end && interval.end > start);
  const prefixEnd = covered[0]?.start <= start ? Math.min(end, covered[0].end) : null;
  const complete = prefixEnd === end;
  const knowPrefix = knownOnset && prefixEnd !== null;
  const observed_count = covered.length ? zero() : null;
  let cumulative = zero();
  const curve = knowPrefix ? [] : null;
  for (const { time, crossings } of groups) {
    if (!covered.some(interval => interval.start <= time && time < interval.end)) continue;
    const count = countCrossings(crossings);
    for (const type of CLASSES) observed_count[type] += count[type];
    if (knowPrefix && time < prefixEnd) {
      cumulative = addCounts(cumulative, count);
      curve.push({ elapsed_ns: time - start, crossings: count, cumulative });
    }
  }
  return { green_start_ns: start, green_end_ns: end, known_onset: knownOnset,
    coverage: complete ? "complete" : covered.length ? "partial" : "missing", observed_count,
    known_until_offset_ns: knowPrefix ? prefixEnd - start : null,
    final_count: complete && knownOnset ? cumulative : null, curve };
}

/**
 * coverage declares half-open intervals where the selected crossing feed was observed.
 * A curve begins only at a known onset and ends at the first data gap. Later observed
 * crossings remain in observed_count, but an interrupted cumulative total stays unknown.
 */
export function summarizeGreenDischarge(windows, groups, coverage) {
  const intervals = normalizedCoverage(coverage);
  const byPhase = windows.map(() => []);
  for (const group of groups) byPhase[group.phase].push(group);
  return { method: METHOD, windows: windows.map((window, phase) => windowDischarge(window, byPhase[phase], intervals)) };
}

function checkpointCount(window, elapsed) {
  if (!window?.known_onset || window.known_until_offset_ns === null) return null;
  if (elapsed === window.green_end_ns - window.green_start_ns) return window.final_count;
  if (elapsed >= window.known_until_offset_ns) return null;
  return window.curve.findLast(point => point.elapsed_ns <= elapsed)?.cumulative ?? zero();
}

function checkpointDifferences(rows, elapsed, index) {
  const paired = rows.map(row => row.checkpoints[index].difference).filter(Boolean);
  const mean = transform => paired.length ? Object.fromEntries(CLASSES.map(type => [type,
    paired.reduce((sum, row) => sum + transform(row[type]), 0) / paired.length])) : null;
  return { elapsed_ns: elapsed, paired_cycles: paired.length, mean_signed_difference: mean(value => value),
    mean_absolute_difference: mean(Math.abs) };
}

/** Pair cycles for the same stop line and signal schedule by their absolute green onset. */
export function compareGreenDischarge(reference, candidate, checkpointsNs) {
  requireValid(reference?.method === METHOD && candidate?.method === METHOD, "Expected cumulative green discharge reports");
  requireValid(Array.isArray(checkpointsNs) && checkpointsNs.every((value, index) =>
    nonnegativeInteger(value) && (!index || value > checkpointsNs[index - 1])), "Expected increasing green-age checkpoints");
  const baseline = new Map(reference.windows.map(row => [row.green_start_ns, row]));
  const measured = new Map(candidate.windows.map(row => [row.green_start_ns, row]));
  const starts = [...new Set([...baseline.keys(), ...measured.keys()])].sort((a, b) => a - b);
  const cycles = starts.map(green_start_ns => {
    const first = baseline.get(green_start_ns);
    const next = measured.get(green_start_ns);
    const checkpoints = checkpointsNs.map(elapsed_ns => {
      const reference_count = checkpointCount(first, elapsed_ns);
      const candidate_count = checkpointCount(next, elapsed_ns);
      return { elapsed_ns, reference_count, candidate_count,
        difference: reference_count && candidate_count ? difference(reference_count, candidate_count) : null };
    });
    return { green_start_ns, reference_coverage: first?.coverage ?? "missing", candidate_coverage: next?.coverage ?? "missing",
      reference_known_onset: first?.known_onset ?? null, candidate_known_onset: next?.known_onset ?? null, checkpoints };
  });
  return { method: METHOD, cycles,
    checkpoints: checkpointsNs.map((elapsed, index) => checkpointDifferences(cycles, elapsed, index)) };
}
