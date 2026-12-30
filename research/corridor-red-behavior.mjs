import { createHash } from "node:crypto";

import { createEngineStream, engineUniform } from "../library/behaviour/index.js";
import { requireLegacyFlag } from "../physics/behaviour-legacy.js";
import { isRecord, requireValid } from "./road-map.mjs";
import { intervalAt, redSignalWindows, isRed } from "./signal-timeline.mjs";

const randomWord = parts => createHash("sha256").update(JSON.stringify(parts)).digest().readUInt32LE();

export function compileRedEntryBehavior(settings, profiles, signalIntervals = [], tolerance, { legacy } = {}) {
  requireLegacyFlag(legacy); // G27 1b: resolved by the world (P1b-T2e)
  if (settings === undefined) return null;
  const { seed, min_red_s: minimum, clear_s: clearance, approach_m: approach, willingness_by_type: probabilities,
    attempt_rate_per_s_by_type: rates } = settings ?? {};
  const rateModel = rates !== undefined;
  const coefficients = rates ?? probabilities;
  requireValid(isRecord(settings) && Number.isSafeInteger(seed) && Number.isFinite(minimum) && minimum >= 0 &&
    Number.isFinite(clearance) && clearance > 0 && Number.isFinite(approach) && approach > 0 &&
    !(rateModel && probabilities !== undefined) && isRecord(coefficients) && Object.keys(coefficients).length > 0 &&
    Object.entries(coefficients).every(([type, value]) => profiles.has(type) && Number.isFinite(value) && value >= 0 &&
      (rateModel || value <= 1)), "Invalid corridor red entry behavior");
  const byType = new Map(Object.entries(coefficients));
  const windows = new Map([...Map.groupBy(signalIntervals, row => row.signal_group_id)].map(([id, rows]) =>
    [id, redSignalWindows(rows.toSorted((a, b) => a.tick - b.tick)).map((red, ordinal) => ({ ...red, ordinal }))]));
  // "off" (G27 1b D11): the willingness and the attempt clock have their own purposes, so the willingness is no longer the
  // queue-start delay draw (隱含第 19 條).
  const stream = legacy ? null : createEngineStream({ engine: "corridor", seed });

  function decide(agent, front, motion, hasSpace) {
    const coefficient = byType.get(agent.type);
    if (!coefficient || agent.redEntry || agent.laneChange || agent.offset_m) return null;
    const next = agent.route.transitions.find(row => row.entry >= front - tolerance);
    if (!next || next.entry - front > approach) return null;
    const movement = next.movementId;
    const group = motion.permits.get(movement)?.groupId;
    const signal = motion.traffic.signals[group];
    if (!isRed(signal?.state) || !Number.isSafeInteger(signal.tick) || motion.traffic.signalFaults?.has(group)) return null;
    const red = intervalAt(windows.get(group) ?? [], motion.tick);
    if (!red?.knownOnset) return null;

    let state = agent.redBehavior;
    if (state?.window !== red || state.movement !== movement) {
      state = { window: red, movement, clearSince: null };
      if (rateModel) {
        const fraction = legacy ? (randomWord([seed, agent.id, group, movement, red.ordinal]) + 0.5) / 2 ** 32
          : engineUniform(stream, "engine.corridor.red_entry_attempt", agent.id, [group, movement, red.ordinal]);
        state.attemptAfter = -Math.log1p(-fraction) / coefficient;
        state.eligibleSeconds = 0;
      } else if (legacy) state.willing = coefficient === 1 || randomWord([seed, agent.id]) / 2 ** 32 < coefficient;
      else state.willing = coefficient === 1 || engineUniform(stream, "engine.corridor.red_entry_willing", agent.id, []) < coefficient;
    }
    if (!rateModel && !state.willing) return { state };

    const permission = { movement, start: red.tick, end: red.until_tick, source: "behavior" };
    const distance = Math.max(0, next.entry - front) + 1;
    if (!hasSpace(permission, distance)) return { state: { ...state, clearSince: null } };
    const clearSince = state.clearSince ?? motion.tick;
    const eligible = (motion.tick - red.tick) * motion.dt >= minimum - tolerance &&
      (motion.tick - clearSince) * motion.dt >= clearance - tolerance;
    state = { ...state, clearSince };
    if (rateModel && eligible) state.eligibleSeconds += motion.dt;
    return { state, ...(eligible && (!rateModel || state.eligibleSeconds >= state.attemptAfter) && { permission }) };
  }
  return Object.assign(decide, { canApproach: (type, distance) => Boolean(byType.get(type)) && distance <= approach });
}
