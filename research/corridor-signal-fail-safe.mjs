import { indexIds, isRecord, requireValid } from "./road-map.mjs";
import { intervalAt } from "./signal-timeline.mjs";

const fallbackStates = new Set(["off", "red", "flashing_red", "flashing_yellow"]);

function mergeFaultWindows(rows) {
  const windows = [];
  for (const { tick, until_tick } of rows.toSorted((a, b) => a.tick - b.tick)) {
    const last = windows.at(-1);
    if (last && tick <= last.until_tick) last.until_tick = Math.max(last.until_tick, until_tick);
    else windows.push({ tick, until_tick });
  }
  return windows;
}

export function compileSignalFailSafes(rows, signalGroups, faultGroups) {
  indexIds(rows, "signal fail-safe");
  if (!rows.length) return null;
  const bySignal = new Map();
  const controllers = rows.map(({ id, detection_ticks: detection, recovery_all_red_ticks: recovery, fallback_displays: displays }) => {
    const members = isRecord(displays) ? Object.entries(displays) : [];
    requireValid(Number.isSafeInteger(detection) && detection >= 0 && Number.isSafeInteger(recovery) && recovery > 0 &&
      members.length > 0 && members.every(([signal, state]) => signalGroups.has(signal) && !bySignal.has(signal) && fallbackStates.has(state)),
    `Invalid signal fail-safe ${id}`);
    for (const [signal, fallback] of members) bySignal.set(signal, { id, fallback });
    const fallback = { fail_safe_id: id, phase: "fallback", display_overrides: Object.fromEntries(members) };
    const allRed = { fail_safe_id: id, phase: "recovery_all_red",
      display_overrides: Object.fromEntries(members.map(([signal]) => [signal, "red"])) };
    const timeline = [];
    for (const { tick, until_tick: end } of mergeFaultWindows(members.flatMap(([signal]) => faultGroups.get(signal) ?? []))) {
      const preceding = timeline.at(-1);
      const relapse = preceding && tick < preceding.until_tick;
      const trigger = relapse ? tick : tick + detection;
      requireValid(Number.isSafeInteger(trigger) && Number.isSafeInteger(end + recovery), `Invalid signal fail-safe duration ${id}`);
      if (trigger >= end) continue;
      if (relapse) preceding.until_tick = tick;
      timeline.push({ tick: trigger, until_tick: end, state: fallback },
        { tick: end, until_tick: end + recovery, state: allRed });
    }
    return { id, timeline };
  });

  function at(tick) {
    const active = new Map();
    for (const { id, timeline } of controllers) {
      const interval = intervalAt(timeline, tick);
      if (interval) active.set(id, interval.state);
    }
    return active;
  }

  function emitChanges(before, after, events) {
    for (const [id] of before) if (!after.has(id)) events.push({ type: "signal_fail_safe_phase", fail_safe_id: id, phase: "normal" });
    for (const [id, state] of after) if (before.get(id) !== state) {
      events.push({ type: "signal_fail_safe_phase", ...structuredClone(state) });
    }
  }

  return { bySignal, at, emitChanges };
}
