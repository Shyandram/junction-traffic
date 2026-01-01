import { isId, isRecord, requireValid } from "./road-map.mjs";

function compileAttentionGaps(rows, duration, id) {
  requireValid(Array.isArray(rows), `Expected attention gaps for driver ${id}`);
  const intervals = Array.from(rows, row => {
    requireValid(isRecord(row) && Number.isSafeInteger(row.tick) && Number.isSafeInteger(row.until_tick) &&
      row.tick >= 0 && row.tick < row.until_tick && row.until_tick <= duration + 1, `Invalid attention gap for driver ${id}`);
    return { start: row.tick, end: row.until_tick };
  }).sort((a, b) => a.start - b.start);
  requireValid(intervals.every((row, index) => !index || intervals[index - 1].end <= row.start),
    `Overlapping attention gaps for driver ${id}`);
  return intervals;
}

export function compileDriverResponse(config, visibility, duration) {
  if (config === undefined) return null;
  requireValid(isRecord(config) && Array.isArray(config.profiles) && config.profiles.length > 0,
    "Expected driver response profiles");
  const observers = new Map(visibility?.observers.map(row => [row.id, row]));
  const byAgent = new Map();
  for (const row of config.profiles) {
    requireValid(isRecord(row) && isId(row.agent_id) && !byAgent.has(row.agent_id), "Invalid or duplicate driver response agent");
    const { agent_id, observer_id, target_ids, reaction_ticks, hold_ticks, max_speed_mps, attention_gaps = [] } = row;
    const observer = observers.get(observer_id);
    requireValid(observer?.agent_id === agent_id && Array.isArray(target_ids) && target_ids.length > 0 &&
      new Set(target_ids).size === target_ids.length && Array.from(target_ids).every(id => observer.target_ids.includes(id)),
    `Invalid driver response visibility observer or targets for ${agent_id}`);
    requireValid(Number.isSafeInteger(reaction_ticks) && reaction_ticks >= 0 && reaction_ticks <= duration &&
      Number.isSafeInteger(hold_ticks) && hold_ticks > 0 && hold_ticks <= duration &&
      Number.isFinite(max_speed_mps) && max_speed_mps >= 0, `Invalid driver response timing or speed for ${agent_id}`);
    byAgent.set(agent_id, { observerId: observer_id, targets: [...target_ids], delay: reaction_ticks, hold: hold_ticks,
      cap: max_speed_mps, gaps: compileAttentionGaps(attention_gaps, duration, agent_id) });
  }
  const usedObservers = new Set([...byAgent.values()].map(profile => profile.observerId));
  return {
    capture(samples) {
      return new Map(samples.filter(row => usedObservers.has(row.observer_id)).map(row => [row.observer_id,
        new Set(row.targets.filter(target => target.status === "visible").map(target => target.target_id))]));
    },
    advance(previous, samples, agents, tick, events) {
      const states = new Map(), caps = new Map(), rows = [];
      for (const { id } of agents) {
        const profile = byAgent.get(id);
        if (profile === undefined) continue;
        const prior = previous.get(id);
        const visible = samples.get(profile.observerId);
        const distracted = profile.gaps.some(({ start, end }) => tick >= start && tick < end);
        const targets = new Map();
        for (const target_id of profile.targets) {
          const state = { ...prior?.get(target_id) };
          const eventFields = { agent_id: id, observer_id: profile.observerId, target_id };
          if (state.active && tick - state.active.started >= profile.hold) {
            events.push({ type: "driver_hazard_response_ended", ...eventFields, noticed_tick: state.active.noticed });
            delete state.active;
          }
          if (distracted) delete state.noticed;
          else if (visible?.has(target_id) === false) {
            delete state.noticed;
            delete state.responded;
          } else if (visible?.has(target_id) && !state.responded && !state.active && state.noticed === undefined) {
            state.noticed = tick;
            events.push({ type: "driver_hazard_noticed", ...eventFields });
          }
          if (state.noticed !== undefined && tick - state.noticed >= profile.delay) {
            state.active = { started: tick, noticed: state.noticed };
            state.responded = true;
            delete state.noticed;
            events.push({ type: "driver_hazard_response_started", ...eventFields, noticed_tick: state.active.noticed,
              max_speed_mps: profile.cap });
          }
          if (state.active) {
            caps.set(id, profile.cap);
            rows.push({ ...eventFields, status: "responding", noticed_tick: state.active.noticed,
              response_decision_tick: state.active.started, max_speed_mps: profile.cap });
          } else if (state.noticed !== undefined) rows.push({ ...eventFields, status: "reaction_delay", noticed_tick: state.noticed });
          if (state.active || state.responded || state.noticed !== undefined) targets.set(target_id, state);
        }
        if (targets.size) states.set(id, targets);
      }
      return { states, caps, rows };
    },
  };
}
