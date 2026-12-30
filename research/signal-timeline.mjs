import { isId, requireValid } from "./road-map.mjs";

export const PERMISSIVE_GREEN = "permissive_green";
export const RED_YELLOW = "red_yellow";
// GB red with amber: "also means STOP" (Traffic Signs Manual ch. 6, 6.1.1), so every rule reads it as red.
export const isRed = state => state === "red" || state === RED_YELLOW;
export const ruleState = state => state === RED_YELLOW ? "red" : state; // what events report (as world.cpp rule_state)
const states = new Set(["red", RED_YELLOW, "yellow", "green", PERMISSIVE_GREEN, "flashing_red", "flashing_yellow", "off", "unknown"]);
const whole = value => Number.isSafeInteger(value) && value >= 0;

// Site packages store one repeating schedule per group: v1 red and green only; v2 adds amber after green, red with amber before it,
// and, for a walk group, a clearance after green (shown as "yellow"), all inside the cycle. Expand for consumers of the existing
// interval API, with the same bounds as finite plans. The same validation is in native/core/world/scenario.cpp parse_signals.
export function expandSignalCycles(cycles, duration) {
  const timed = cycles?.format === "red-green-cycle-v2";
  requireValid((timed || cycles?.format === "red-green-cycle-v1") && Array.isArray(cycles.groups), "Invalid cyclic signal plan");
  const ids = new Set();
  const limit = duration + 1;
  return cycles.groups.flatMap(group => {
    const { signal_group_id, cycle_ticks, green_from_tick, green_until_tick, source } = group;
    const { yellow_ticks: yellow, red_yellow_ticks: redYellow, walk_clearance_ticks: walk } = timed ? group : {};
    const after = walk ?? yellow ?? 0, before = redYellow ?? 0;
    requireValid(isId(signal_group_id) && isId(source) && !ids.has(signal_group_id) &&
      Number.isSafeInteger(cycle_ticks) && Number.isSafeInteger(green_from_tick) && Number.isSafeInteger(green_until_tick) &&
      green_from_tick >= 0 && green_until_tick > green_from_tick && green_until_tick <= cycle_ticks &&
      [yellow, redYellow, walk].every(value => value === undefined || whole(value)) &&
      (walk === undefined || yellow === undefined && redYellow === undefined) &&
      green_until_tick - green_from_tick + after + before <= cycle_ticks,
    `Invalid cyclic signal plan for ${signal_group_id}`);
    ids.add(signal_group_id);
    const rows = [];
    const append = (tick, until_tick, state) => {
      const from = Math.max(0, tick), until = Math.min(until_tick, limit);
      if (from < until) rows.push({ tick: from, until_tick: until, state, signal_group_id, source });
    };
    if (timed) {
      const green = green_until_tick - green_from_tick;
      for (let start = green_from_tick - cycle_ticks; start < limit; start += cycle_ticks) {
        append(start, start + green, "green");
        append(start + green, start + green + after, "yellow");
        append(start + green + after, start + cycle_ticks - before, "red");
        append(start + cycle_ticks - before, start + cycle_ticks, RED_YELLOW);
      }
      return rows;
    }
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
    if (isRed(row.state)) {
      if (isRed(previous?.state) && previous.until_tick === row.tick) windows.at(-1).until_tick = row.until_tick;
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
    const before = runs[index - 1];
    const knownOnset = before?.state === "green" && before.until_tick === row.tick;
    let redUntilTick = row.until_tick;
    for (let next = index + 1; isRed(runs[next]?.state) && runs[next].tick === redUntilTick; next++) redUntilTick = runs[next].until_tick;
    return [{ tick: row.tick, until_tick: row.until_tick, knownOnset, redUntilTick }];
  });
}
