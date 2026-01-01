import { isId, requireValid } from "./road-map.mjs";

export const PERMISSIVE_GREEN = "permissive_green";
const states = new Set(["red", "yellow", "green", PERMISSIVE_GREEN, "flashing_red", "flashing_yellow", "off", "unknown"]);

// Site packages store one repeating red/green schedule per group. Expand for
// consumers of the existing interval API, with the same bounds as finite plans.
export function expandSignalCycles(cycles, duration) {
  requireValid(cycles?.format === "red-green-cycle-v1" && Array.isArray(cycles.groups), "Invalid cyclic signal plan");
  const ids = new Set();
  const limit = duration + 1;
  return cycles.groups.flatMap(({ signal_group_id, cycle_ticks, green_from_tick, green_until_tick, source }) => {
    requireValid(isId(signal_group_id) && isId(source) && !ids.has(signal_group_id) &&
      Number.isSafeInteger(cycle_ticks) && Number.isSafeInteger(green_from_tick) && Number.isSafeInteger(green_until_tick) &&
      green_from_tick >= 0 && green_until_tick > green_from_tick && green_until_tick <= cycle_ticks,
    `Invalid cyclic signal plan for ${signal_group_id}`);
    ids.add(signal_group_id);
    const rows = [];
    const append = (tick, until_tick, state) => rows.push({ tick, until_tick, state, signal_group_id, source });
    let from = 0;
    for (let green = green_from_tick; green < limit; green += cycle_ticks) {
      if (from < green) append(from, green, "red");
      from = Math.min(green + green_until_tick - green_from_tick, limit);
      append(green, from, "green");
    }
    if (from < limit) append(from, limit, "red");
    return rows;
  });
}

export function indexSignals(intervals, signalIds) {
  requireValid(Array.isArray(intervals), "Expected signal intervals array");
  const groups = new Map([...signalIds].map(id => [id, []]));
  for (const row of intervals) {
    const group = groups.get(row?.signal_group_id);
    requireValid(group, `Unknown signal group: ${row?.signal_group_id}`);
    requireValid(Number.isSafeInteger(row.tick) && row.tick >= 0 && Number.isSafeInteger(row.until_tick) &&
      row.until_tick > row.tick && states.has(row.state) && isId(row.source),
    `Invalid signal interval for ${row.signal_group_id}`);
    group.push({ ...row });
  }
  for (const [id, rows] of groups) sortIntervals(rows, "Signal", id);
  return groups;
}

export function sortIntervals(rows, label, id) {
  rows.sort((a, b) => a.tick - b.tick);
  for (let index = 1; index < rows.length; index++) {
    requireValid(rows[index - 1].until_tick <= rows[index].tick, `${label} intervals overlap for ${id}`);
  }
}

export function intervalAt(rows, tick) {
  let from = 0;
  let to = rows.length;
  while (from < to) {
    const middle = (from + to) >>> 1;
    if (rows[middle].until_tick <= tick) from = middle + 1;
    else to = middle;
  }
  return rows[from]?.tick <= tick ? rows[from] : undefined;
}

export function redSignalWindows(intervals) {
  const windows = [];
  let previous;
  for (const row of intervals) {
    if (row.state === "red") {
      if (previous?.state === "red" && previous.until_tick === row.tick) windows.at(-1).until_tick = row.until_tick;
      else windows.push({ tick: row.tick, until_tick: row.until_tick,
        knownOnset: previous?.until_tick === row.tick && (previous.state === "green" || previous.state === "yellow") });
    }
    previous = row;
  }
  return windows;
}

export function yellowSignalWindows(intervals) {
  const runs = [];
  for (const { tick, until_tick, state } of intervals) {
    const last = runs.at(-1);
    if (last?.state === state && last.until_tick === tick) last.until_tick = until_tick;
    else runs.push({ tick, until_tick, state });
  }
  return runs.flatMap((row, index) => {
    if (row.state !== "yellow") return [];
    const before = runs[index - 1], after = runs[index + 1];
    const knownOnset = before?.state === "green" && before.until_tick === row.tick;
    const redUntilTick = after?.state === "red" && after.tick === row.until_tick ? after.until_tick : row.until_tick;
    return [{ tick: row.tick, until_tick: row.until_tick, knownOnset, redUntilTick }];
  });
}
