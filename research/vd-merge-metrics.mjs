function gapsBetween(crossings, secondsPerTick) {
  return crossings.slice(1).map((row, index) => ({
    seconds: (row.tick - crossings[index].tick) * secondsPerTick,
    same: row.approach_lane_id === crossings[index].approach_lane_id,
  }));
}

function headway(gaps) {
  const ordered = gaps.toSorted((a, b) => a - b);
  const n = ordered.length;
  return { samples: n, mean_s: n ? ordered.reduce((sum, time) => sum + time, 0) / n : null,
    p50_s: n ? ordered[Math.ceil(n * 0.5) - 1] : null, p90_s: n ? ordered[Math.ceil(n * 0.9) - 1] : null };
}

export function summarizeVdMergeDiagnostics(windows, secondsPerTick) {
  const count = new Map();
  const gaps = [];
  let max_consecutive_same_approach = 0;
  const waitSeconds = { merge_queue: 0, merge_yield: 0 };
  for (const { crossings, wait_vehicle_ticks } of windows) {
    let previous;
    let consecutive = 0;
    for (const row of crossings) {
      const approach = row.approach_lane_id;
      count.set(approach, (count.get(approach) ?? 0) + 1);
      consecutive = previous === approach ? consecutive + 1 : 1;
      previous = approach;
      max_consecutive_same_approach = Math.max(consecutive, max_consecutive_same_approach);
    }
    gaps.push(...gapsBetween(crossings, secondsPerTick));
    for (const reason of Object.keys(waitSeconds)) waitSeconds[reason] += (wait_vehicle_ticks[reason] ?? 0) * secondsPerTick;
  }
  return { crossings_by_approach: Object.fromEntries(count), max_consecutive_same_approach,
    merge_wait_vehicle_seconds: waitSeconds.merge_queue + waitSeconds.merge_yield, merge_wait_by_reason_vehicle_seconds: waitSeconds,
    discharge_headway: { all: headway(gaps.map(row => row.seconds)),
      same_approach: headway(gaps.filter(row => row.same).map(row => row.seconds)),
      changed_approach: headway(gaps.filter(row => !row.same).map(row => row.seconds)) } };
}
