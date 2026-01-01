import { isCannotStopEvent } from "./corridor-overrun.mjs";
import { isId, isRecord, isVector, requireValid } from "./road-map.mjs";

function speedOf(agent) {
  requireValid(isVector(agent.velocity_mps), `Invalid transfer observation velocity for ${agent.id}`);
  return Math.hypot(...agent.velocity_mps);
}

export function createVdLaneTransferAudit(step_ns) {
  requireValid(Number.isSafeInteger(step_ns) && step_ns > 0, "Invalid lane transfer audit step");
  const seconds = ticks => ticks * step_ns / 1e9;
  const active = new Map();
  const blocked = new Map();
  const completedTicks = [];
  let previousTick = null;
  let intents = 0;
  let starts = 0;
  let safetyBrakes = 0;
  let zeroSpeedStarts = 0;
  let longestStopTicks = 0;

  function start(event, agents) {
    const { agent_id: id, zone_id: zoneId, tick, decision_tick: decision = tick - 1 } = event;
    requireValid(isId(id) && Number.isSafeInteger(decision) && decision >= 0 && decision < tick,
      `Invalid lane transfer start for ${id}`);
    requireValid(!active.has(id), `Duplicate lane transfer start for ${id}`);
    let speed = event.speed_mps;
    if (speed === undefined) {
      const agent = agents.find(row => row.id === id);
      if (agent) speed = speedOf(agent);
    }
    requireValid(speed === undefined || (Number.isFinite(speed) && speed >= 0), `Invalid transfer start speed for ${id}`);
    if (speed === 0) zeroSpeedStarts++;
    starts++;
    active.set(id, { zoneId, decision, stoppedTicks: 0, longestStopTicks: 0 });
  }

  function finish(event) {
    const { agent_id: id, zone_id: zoneId, tick } = event;
    const transfer = active.get(id);
    requireValid(transfer, `Lane transfer completion without a start for ${id}`);
    requireValid(zoneId === undefined || transfer.zoneId === undefined || zoneId === transfer.zoneId,
      `Mismatched lane transfer completion zone for ${id}`);
    completedTicks.push(tick - transfer.decision);
    active.delete(id);
  }

  function step({ events, observation: { tick, agents } }) {
    requireValid(Number.isSafeInteger(tick) && tick >= 0 && (previousTick === null || tick === previousTick + 1),
      "Expected consecutive lane transfer audit frames");
    for (const event of events) {
      switch (event.type) {
        case "lane_change_intent":
          intents++;
          break;
        case "lane_change_start":
          requireValid(event.tick === tick, "Lane transfer start tick does not match its frame");
          start(event, agents);
          break;
        case "lane_change_end":
          requireValid(event.tick === tick, "Lane transfer completion tick does not match its frame");
          finish(event);
          break;
        case "lane_change_blocked":
          requireValid(isId(event.agent_id) && isId(event.reason), "Invalid blocked lane transfer event");
          if (!blocked.has(event.reason)) blocked.set(event.reason, new Set());
          blocked.get(event.reason).add(event.agent_id);
          break;
        case "safety_brake":
          safetyBrakes++;
          break;
        default:
          if (isCannotStopEvent(event)) safetyBrakes++; // R28: an overrun ("off") counts where safety_brake did
      }
    }
    const observed = new Set();
    for (const agent of agents) {
      const change = agent.lane_change;
      if (change === undefined) continue;
      const transfer = active.get(agent.id);
      requireValid(transfer, `Active lane transfer observation without a start for ${agent.id}`);
      requireValid(isRecord(change) && !observed.has(agent.id) &&
        (change.zone_id === undefined || transfer.zoneId === undefined || change.zone_id === transfer.zoneId),
      `Invalid or duplicate lane transfer observation for ${agent.id}`);
      observed.add(agent.id);
      transfer.speed = speedOf(agent);
      transfer.progress = change.progress ?? null;
      transfer.wait = agent.wait_reason ?? null;
      transfer.stoppedTicks = transfer.speed === 0 ? transfer.stoppedTicks + 1 : 0;
      transfer.longestStopTicks = Math.max(transfer.longestStopTicks, transfer.stoppedTicks);
      longestStopTicks = Math.max(longestStopTicks, transfer.stoppedTicks);
    }
    requireValid(observed.size === active.size, "Active lane transfer missing from frame observation");
    previousTick = tick;
  }

  function result() {
    const ordered = completedTicks.toSorted((a, b) => a - b);
    const finishes = ordered.length;
    const midpoint = Math.floor(finishes / 2);
    return {
      intents, starts, finishes, safety_brakes: safetyBrakes, in_progress_at_end: active.size,
      vehicles_blocked_by_reason: Object.fromEntries([...blocked].map(([reason, ids]) => [reason, ids.size])),
      completed_duration_s: {
        max: finishes ? seconds(ordered.at(-1)) : null,
        median: finishes ? seconds((ordered[midpoint] + ordered[Math.floor((finishes - 1) / 2)]) / 2) : null,
      },
      longest_stopped_duration_s: seconds(longestStopTicks),
      zero_speed_starts: zeroSpeedStarts,
      active_at_end: [...active].map(([id, transfer]) => ({
        agent_id: id, zone_id: transfer.zoneId ?? null, progress: transfer.progress,
        duration_s: seconds(previousTick - transfer.decision), stopped_duration_s: seconds(transfer.stoppedTicks),
        longest_stopped_duration_s: seconds(transfer.longestStopTicks), speed_mps: transfer.speed, wait_reason: transfer.wait,
      })),
    };
  }

  return { step, result };
}
