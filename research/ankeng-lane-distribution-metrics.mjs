import { indexIds, isId, isRecord, requireValid } from "./road-map.mjs";

function indexSeries(bins, detectorId, name) {
  requireValid(Array.isArray(bins), `Expected detector minutes for ${name}`);
  const byMinute = new Map();
  let lastMinute = -1;
  let lastTimestamp = -Infinity;
  for (const bin of bins) {
    const { minute_index: minute, label_utc: label, detectors } = bin ?? {};
    const timestamp = typeof label === "string" ? Date.parse(label) : NaN;
    requireValid(Number.isFinite(timestamp), `Invalid timestamp for ${name} minute ${minute}`);
    requireValid(Number.isSafeInteger(minute) && minute > lastMinute && timestamp > lastTimestamp,
      `Expected chronological detector minutes for ${name} at minute ${minute}`);
    lastMinute = minute;
    lastTimestamp = timestamp;
    indexIds(detectors, `${name} detector`);
    const detector = detectors.find(row => row.id === detectorId);
    const counts = new Map();
    if (detector) {
      indexIds(detector.lanes, `${name} ${detectorId} lane`);
      for (const { id, volume } of detector.lanes) {
        requireValid(volume == null || (Number.isSafeInteger(volume) && volume >= 0),
          `Invalid vehicle count for ${name} ${detectorId}/${id} at minute ${minute}`);
        counts.set(id, volume ?? null);
      }
    }
    byMinute.set(minute, { timestamp, counts });
  }
  return byMinute;
}

function validateLaneIds(series, laneIds, detectorId, name) {
  const expected = new Set(laneIds);
  for (const [minute, { counts }] of series) {
    for (const id of counts.keys()) {
      requireValid(expected.has(id), `Unexpected lane ID ${id} for ${name} ${detectorId} at minute ${minute}`);
    }
  }
}

function completeCounts(row, laneIds) {
  if (!row || row.counts.size !== laneIds.length) return null;
  const counts = laneIds.map(id => row.counts.get(id));
  return counts.some(count => count === null) ? null : counts;
}

function sum(counts) {
  return counts.reduce((total, count) => total + count, 0);
}

export function compareLaneDistributions(field, simulatedByVariant, detectorId = "downstream") {
  requireValid(isId(detectorId), "Expected a detector ID");
  requireValid(isRecord(simulatedByVariant) && Object.keys(simulatedByVariant).length > 0,
    "Expected at least one simulated lane distribution variant");
  const observed = indexSeries(field, detectorId, "observed");
  const observedMinutes = new Map();
  let laneIds = [];
  for (const [minute, { timestamp, counts }] of observed) {
    // Use the fullest observed lane declaration, including lanes whose counts are missing.
    if (counts.size > laneIds.length) laneIds = [...counts.keys()];
    observedMinutes.set(timestamp, minute);
  }
  validateLaneIds(observed, laneIds, detectorId, "observed");

  const variants = Object.entries(simulatedByVariant).map(([name, bins]) => {
    const series = indexSeries(bins, detectorId, name);
    if (laneIds.length) validateLaneIds(series, laneIds, detectorId, name);
    for (const [minute, { timestamp }] of series) {
      requireValid(!observed.has(minute) || observed.get(minute).timestamp === timestamp,
        `Mismatched detector timestamp for ${name} minute ${minute}`);
      requireValid(!observedMinutes.has(timestamp) || observedMinutes.get(timestamp) === minute,
        `Mismatched detector minute index for ${name} minute ${minute}`);
    }
    return { name, series, weightedError: 0, lanes: laneIds.map(() => ({ simulatedCount: 0, absoluteError: 0 })) };
  });

  const pairedMinutes = [];
  const observedByLane = laneIds.map(() => 0);
  let observedCount = 0;
  for (const [minute, row] of observed) {
    const counts = completeCounts(row, laneIds);
    const total = counts ? sum(counts) : 0;
    if (!total) continue;
    const estimates = variants.map(({ series }) => completeCounts(series.get(minute), laneIds));
    if (estimates.some(estimate => estimate === null)) continue;

    pairedMinutes.push(minute);
    observedCount += total;
    counts.forEach((count, lane) => { observedByLane[lane] += count; });
    for (const [index, variant] of variants.entries()) {
      const estimate = estimates[index];
      const simulatedCount = sum(estimate);
      let shareError = 0;
      for (const [lane, count] of counts.entries()) {
        const stats = variant.lanes[lane];
        stats.simulatedCount += estimate[lane];
        stats.absoluteError += Math.abs(count - estimate[lane]);
        if (simulatedCount) shareError += Math.abs(count / total - estimate[lane] / simulatedCount);
      }
      variant.weightedError += total * (simulatedCount ? Math.min(1, shareError / 2) : 1);
    }
  }

  return {
    detector_id: detectorId, lane_ids: laneIds, paired_minutes: pairedMinutes.length,
    paired_minute_indices: pairedMinutes, observed_count: observedCount,
    variants: Object.fromEntries(variants.map(({ name, weightedError, lanes }) => [name, {
      weighted_total_variation: observedCount ? weightedError / observedCount : null,
      lanes: Object.fromEntries(lanes.map(({ simulatedCount, absoluteError }, index) => [laneIds[index], {
        observed_count: observedByLane[index], simulated_count: simulatedCount,
        volume_mae: pairedMinutes.length ? absoluteError / pairedMinutes.length : null,
      }])),
    }])),
  };
}
