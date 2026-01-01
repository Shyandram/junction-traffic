import { continuousGreenWindows, groupGreenCrossings, summarizeGreenDischarge } from "./green-discharge-comparison.mjs";
import { isVector, requireValid } from "./road-map.mjs";

const SECOND_NS = 1e9;
const MIN_OVERLAP_M = 0.1;
const MIN_LATERAL_GAP_M = 0.15;
const MAX_ELEVATION_DIFFERENCE_M = 0.5;
const MIN_FORWARD_ALIGNMENT = Math.SQRT1_2;
const NEAR_GAPS_NS = [500_000_000, SECOND_NS];
const GREEN_AGE_STARTS_S = [0, 3, 8];
const bands = ["same_band", "different_band", "outside_band", "unknown_band"];
const evidenceTypes = ["side_by_side", "inline_only", "ambiguous", "no_common_snapshot"];

const isXY = value => Array.isArray(value) && value.length === 2 && value.every(Number.isFinite);
const dot = ([ax, ay], [bx, by]) => ax * bx + ay * by;
const cross = ([ax, ay], [bx, by]) => ax * by - ay * bx;
const difference = ([ax, ay], [bx, by]) => [ax - bx, ay - by];
const overlap = (firstLow, firstHigh, secondLow, secondHigh) => Math.min(firstHigh, secondHigh) - Math.max(firstLow, secondLow);

export function amitSourceDischargeBody({ source_front_xy_m, source_rear_xy_m, width_m, position_m }) {
  if (!isXY(source_front_xy_m) || !isXY(source_rear_xy_m)) return null;
  const reflect = ([x, y]) => [x, -y || 0];
  return { front: reflect(source_front_xy_m), rear: reflect(source_rear_xy_m), width_m, z_m: position_m?.[2] ?? 0 };
}

export function simulatedBody({ position_m, yaw_rad, length_m, width_m }) {
  if (!isVector(position_m) || !Number.isFinite(yaw_rad) || !Number.isFinite(length_m) || length_m <= 0) return null;
  const [x, y, z_m] = position_m;
  const dx = Math.cos(yaw_rad) * length_m / 2;
  const dy = Math.sin(yaw_rad) * length_m / 2;
  return { front: [x + dx, y + dy], rear: [x - dx, y - dy], width_m, z_m };
}

function bandFor(fraction, stopBreaks, reverse) {
  if (!stopBreaks || !Number.isFinite(fraction) || fraction < 0 || fraction > 1) return undefined;
  const t = reverse ? 1 - fraction : fraction;
  if (t < stopBreaks[0] || t > stopBreaks.at(-1)) return -1;
  const upper = stopBreaks.findIndex(boundary => t < boundary);
  return upper < 0 ? stopBreaks.length - 2 : upper - 1;
}

function relation(first, next) {
  if (first === -1 || next === -1) return "outside_band";
  if (first === undefined || next === undefined) return "unknown_band";
  return first === next ? "same_band" : "different_band";
}

function observationsFor(snapshot, origin, forward, left, gateForward, approachDistanceM, elevation) {
  if (!snapshot || !isXY(snapshot.front) || !isXY(snapshot.rear) || !Number.isFinite(snapshot.width_m) ||
      snapshot.width_m <= 0 || !Number.isFinite(snapshot.z_m) ||
      Math.abs(snapshot.z_m - elevation) > MAX_ELEVATION_DIFFERENCE_M) return null;
  const front = difference(snapshot.front, origin);
  const rear = difference(snapshot.rear, origin);
  const frontDistance = dot(front, gateForward);
  if (frontDistance < -approachDistanceM || frontDistance > 1e-8) return null;
  const axis = difference(front, rear);
  const length = Math.hypot(...axis);
  if (!(length > 1e-8) || dot(axis, forward) < length * MIN_FORWARD_ALIGNMENT) return null;
  const side = [-axis[1] / length, axis[0] / length];
  const halfWidth = snapshot.width_m / 2;
  const projected = direction => {
    const a = dot(front, direction);
    const b = dot(rear, direction);
    const lateralPadding = halfWidth * Math.abs(dot(side, direction));
    return [Math.min(a, b) - lateralPadding, Math.max(a, b) + lateralPadding];
  };
  return { longitudinal: projected(forward), lateral: projected(left), z: snapshot.z_m };
}

function bodyEvidence(first, next, firstTime, lookbackNs) {
  const earliest = firstTime - lookbackNs;
  let a = first.findIndex(row => row.time >= earliest);
  let b = next.findIndex(row => row.time >= earliest);
  let compared = false;
  let inline = false;
  while (a >= 0 && b >= 0 && first[a]?.time <= firstTime && next[b]?.time <= firstTime) {
    if (first[a].time < next[b].time) { a++; continue; }
    if (next[b].time < first[a].time) { b++; continue; }
    const [one, two] = [first[a++], next[b++]];
    if (Math.abs(one.z - two.z) > MAX_ELEVATION_DIFFERENCE_M) continue;
    compared = true;
    const longitudinal = overlap(...one.longitudinal, ...two.longitudinal);
    const lateral = overlap(...one.lateral, ...two.lateral);
    if (longitudinal >= MIN_OVERLAP_M && lateral <= -MIN_LATERAL_GAP_M) return "side_by_side";
    if (longitudinal <= 0 && lateral >= MIN_OVERLAP_M) inline = true;
  }
  if (inline) return "inline_only";
  return compared ? "ambiguous" : "no_common_snapshot";
}

function quantile(sorted, fraction) {
  if (!sorted.length) return null;
  const index = (sorted.length - 1) * fraction;
  const left = Math.floor(index);
  return (sorted[left] + (sorted[Math.ceil(index)] - sorted[left]) * (index - left)) / SECOND_NS;
}

function describeNearGaps(pairs, limit) {
  const near = pairs.filter(pair => pair.gap <= limit);
  return { maximum_gap_s: limit / SECOND_NS, pairs: near.length,
    fraction: pairs.length ? near.length / pairs.length : null,
    side_by_side_pairs: near.filter(pair => pair.evidence === "side_by_side").length };
}

function describePairs(pairs) {
  const gaps = pairs.map(pair => pair.gap).sort((a, b) => a - b);
  const body_evidence = Object.fromEntries(evidenceTypes.map(type => [type, 0]));
  for (const { evidence } of pairs) body_evidence[evidence]++;
  const near_simultaneous = NEAR_GAPS_NS.map(limit => describeNearGaps(pairs, limit));
  return { pairs: pairs.length, gap_p50_s: quantile(gaps, 0.5), gap_p90_s: quantile(gaps, 0.9), near_simultaneous, body_evidence };
}

function describeGreenAges(pairs) {
  const summarize = bucket => ({ pairs: bucket.length,
    exactly_simultaneous_pairs: bucket.filter(pair => pair.gap === 0).length,
    near_simultaneous: describeNearGaps(bucket, NEAR_GAPS_NS[0]) });
  const bins = GREEN_AGE_STARTS_S.map((start_s, index) => {
    const end_s = GREEN_AGE_STARTS_S[index + 1] ?? null;
    return { start_s, end_s, ...summarize(pairs.filter(({ greenAge }) =>
      greenAge !== null && greenAge >= start_s * SECOND_NS && (end_s === null || greenAge < end_s * SECOND_NS))) };
  });
  return { origin: "aligned_red_or_yellow_to_green_transition", pair_time: "earlier_stop_crossing",
    bins, unknown_onset: summarize(pairs.filter(({ greenAge }) => greenAge === null)) };
}

function firstMotorcyclePassages(groups, windows, captureGreenWindows) {
  const firstTimes = new Map();
  for (const { phase, time, crossings } of groups) {
    if (!firstTimes.has(phase) && crossings.some(row => row.type === "motorcycle")) firstTimes.set(phase, time);
  }
  const offsets = [];
  const knownWindows = [];
  let known_onset_windows = 0;
  let unknown_onset_windows_with_passage = 0;
  for (const [phase, { start, knownOnset }] of windows.entries()) {
    const time = firstTimes.get(phase);
    if (knownOnset) {
      known_onset_windows++;
      if (time !== undefined) offsets.push(time - start);
      if (captureGreenWindows) knownWindows.push({ green_start_ns: start,
        first_passage_offset_s: time === undefined ? null : (time - start) / SECOND_NS });
    } else if (time !== undefined) unknown_onset_windows_with_passage++;
  }
  offsets.sort((a, b) => a - b);
  return { known_onset_windows, known_onset_windows_with_passage: offsets.length,
    unknown_onset_windows: windows.length - known_onset_windows, unknown_onset_windows_with_passage,
    offset_p50_s: quantile(offsets, 0.5), offset_p90_s: quantile(offsets, 0.9),
    ...(captureGreenWindows && { windows: knownWindows }) };
}

/**
 * Measure ordered motorcycle stop passages and body geometry observed in a common pre-crossing frame.
 * Pass the same finite stop line and selected signal intervals used by the directed-line observer,
 * then give result() its retained cohort of passage records. Supply body(agent) to override the
 * model's pose-based front and rear with { front: [x, y], rear: [x, y], width_m, z_m } in ENU.
 * Supply cumulativeDischargeCoverage to opt into the cumulative mixed-vehicle discharge report.
 */
export function createAmitDischargeObserver({ stop, signalIntervals, stepNs, stopBreaks, include = () => true,
  body = simulatedBody, lookbackS = 3, approachDistanceM = 12, captureGreenWindows = false, cumulativeDischargeCoverage } = {}) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0 && typeof include === "function" && typeof body === "function" &&
    Number.isFinite(lookbackS) && lookbackS > 0 && Number.isSafeInteger(Math.round(lookbackS * SECOND_NS)) &&
    Number.isFinite(approachDistanceM) && approachDistanceM > 0, "Invalid AMIT discharge settings");
  requireValid(stop?.line_m?.length === 2 && stop.line_m.every(isVector) && stop.line_m[0][2] === stop.line_m[1][2] &&
    isXY(stop.direction_xy), "Expected a planar AMIT discharge stop line and forward direction");
  requireValid(stopBreaks === undefined || (Array.isArray(stopBreaks) && stopBreaks.length >= 2 &&
    [...stopBreaks].every((value, index) => Number.isFinite(value) && value >= 0 && value <= 1 &&
      (index === 0 || value > stopBreaks[index - 1]))), "Invalid AMIT discharge band boundaries");
  const boundaries = stopBreaks?.slice();
  const [origin, end] = stop.line_m;
  const tangent = difference(end, origin);
  const forwardLength = Math.hypot(...stop.direction_xy);
  const lineLength = Math.hypot(...tangent);
  const alignment = cross(stop.direction_xy, tangent);
  requireValid(forwardLength > 0 && lineLength > 0 && Math.abs(alignment) > 1e-8, "Expected a transverse AMIT discharge stop line");
  const forward = stop.direction_xy.map(value => value / forwardLength);
  const left = [-forward[1], forward[0]];
  const reverse = alignment > 0;
  const sign = reverse ? -1 : 1;
  const gateForward = [sign * -tangent[1] / lineLength, sign * tangent[0] / lineLength];
  const windows = continuousGreenWindows(signalIntervals, stepNs);
  const lookbackNs = Math.round(lookbackS * SECOND_NS);
  const snapshots = new Map();
  let lastTime = -1;

  return {
    observe({ time_ns, agents }) {
      requireValid(Number.isSafeInteger(time_ns) && time_ns > lastTime && Array.isArray(agents), "Expected increasing AMIT discharge frames");
      lastTime = time_ns;
      for (const agent of agents) {
        if (agent.type !== "motorcycle" || agent.valid !== true || !include(agent)) continue;
        const geometry = observationsFor(body(agent), origin, forward, left, gateForward, approachDistanceM, origin[2]);
        if (!geometry) continue;
        if (!snapshots.has(agent.id)) snapshots.set(agent.id, []);
        snapshots.get(agent.id).push({ time: time_ns, ...geometry });
      }
    },
    result(records) {
      requireValid(Array.isArray(records), "Expected AMIT discharge passages");
      const groups = groupGreenCrossings(records.filter(row => row.line_id === "stop" && row.signal_state === "green"), windows);
      const pairs = [];
      let exactly_simultaneous_pairs = 0;
      let skipped_ambiguous_adjacent_groups = 0;
      const addPair = (first, next, phase) => {
        if (first.type !== "motorcycle" || next.type !== "motorcycle" || first.agent_id === next.agent_id) return;
        const gap = next.time_ns - first.time_ns;
        if (gap === 0) exactly_simultaneous_pairs++;
        const { start, knownOnset } = windows[phase];
        pairs.push({ gap, greenAge: knownOnset ? first.time_ns - start : null,
          band: relation(bandFor(first.line_fraction, boundaries, reverse), bandFor(next.line_fraction, boundaries, reverse)),
          evidence: bodyEvidence(snapshots.get(first.agent_id) ?? [], snapshots.get(next.agent_id) ?? [], first.time_ns, lookbackNs) });
      };
      for (const [index, group] of groups.entries()) {
        const previous = groups[index - 1];
        if (previous?.phase === group.phase) {
          if (previous.crossings.length === 1 && group.crossings.length === 1) {
            addPair(previous.crossings[0], group.crossings[0], group.phase);
          }
          else skipped_ambiguous_adjacent_groups++;
        }
        const motorcycles = group.crossings.filter(row => row.type === "motorcycle");
        for (let a = 0; a < motorcycles.length; a++) {
          for (let b = a + 1; b < motorcycles.length; b++) addPair(motorcycles[a], motorcycles[b], group.phase);
        }
      }
      return { method: "amit-motorcycle-discharge-v1", exactly_simultaneous_pairs, skipped_ambiguous_adjacent_groups,
        settings: { lookback_s: lookbackS, approach_distance_m: approachDistanceM, min_longitudinal_overlap_m: MIN_OVERLAP_M,
          min_lateral_gap_m: MIN_LATERAL_GAP_M, min_inline_lateral_overlap_m: MIN_OVERLAP_M, max_heading_to_approach_deg: 45,
          max_elevation_difference_m: MAX_ELEVATION_DIFFERENCE_M },
        ...describePairs(pairs), by_band: Object.fromEntries(bands.map(band => [band, describePairs(pairs.filter(pair => pair.band === band))])),
        by_green_age: describeGreenAges(pairs), first_motorcycle_passage_by_green: firstMotorcyclePassages(groups, windows, captureGreenWindows),
        ...(cumulativeDischargeCoverage !== undefined &&
          { cumulative_vehicle_discharge: summarizeGreenDischarge(windows, groups, cumulativeDischargeCoverage) }) };
    },
  };
}
