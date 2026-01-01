import { createHash } from "node:crypto";
import { ClosedLoopWorld, createCapacityScenario } from "./closed-loop.mjs";

function measureScenario(scenario) {
  const world = new ClosedLoopWorld();
  const digest = createHash("sha256");
  digest.update(JSON.stringify(world.reset(scenario)));
  const byType = Object.fromEntries(["car", "motorcycle"].map(type =>
    [type, { requested: 0, admitted: 0, completed: 0, active: 0, pending: 0, peak_waiting: 0, waiting_agent_s: 0 }]));
  const waitingTicks = { car: 0, motorcycle: 0 };
  const pendingRequests = new Map();
  const recovery = scenario.recoveryWindows.map(window => ({ ...window, clear_tick: null, seconds_to_clear: null }));
  const stepSeconds = scenario.manifest.step_ns / 1e9;
  let recoveryIndex = 0;
  let entered = 0;
  let released = 0;
  let cleared = 0;
  let peakOccupancy = 0;
  let peakApproachQueue = 0;
  let entryLatencyTicks = 0;
  let capacityWaitTicks = 0;

  let result;
  do {
    result = world.step();
    digest.update("\n" + JSON.stringify(result));
    const { observation, events } = result;
    for (const event of events) {
      switch (event.type) {
        case "arrival_requested":
          byType[event.agent_type].requested++;
          pendingRequests.set(event.agent_id, { id: event.agent_id, type: event.agent_type, request_tick: event.tick });
          break;
        case "spawn":
          byType[event.agent_type].admitted++;
          pendingRequests.delete(event.agent_id);
          break;
        case "despawn": byType[event.agent_type].completed++; break;
        case "box_enter":
          entered++;
          entryLatencyTicks += event.tick - event.request_tick;
          break;
        case "box_release": released++; break;
        case "box_clear": cleared++; break;
      }
    }
    peakOccupancy = Math.max(peakOccupancy, entered - cleared);
    const waiting = { car: 0, motorcycle: 0 };
    for (const agent of observation.agents) {
      if (agent.wait_reason !== null || agent.behavior === "box_waiting") waiting[agent.type]++;
    }
    for (const [type, count] of Object.entries(waiting)) {
      waitingTicks[type] += count;
      byType[type].peak_waiting = Math.max(byType[type].peak_waiting, count);
    }
    const riders = observation.agents.filter(agent => agent.type === "motorcycle");
    const queued = riders.filter(agent => agent.behavior === "approach" && agent.wait_reason !== null);
    peakApproachQueue = Math.max(peakApproachQueue, queued.length);
    capacityWaitTicks += queued.filter(agent => agent.wait_reason === "capacity").length;
    const window = recovery[recoveryIndex];
    if (window && observation.tick >= window.until_tick) recoveryIndex++;
    if (window && observation.tick >= window.start_tick && observation.tick < window.until_tick &&
      window.clear_tick === null && riders.length === 0 && observation.pending.motorcycle === 0) {
      window.clear_tick = observation.tick;
      window.seconds_to_clear = (observation.tick - window.start_tick) * stepSeconds;
    }
  } while (!result.done);

  const { observation } = result;
  for (const agent of observation.agents) byType[agent.type].active++;
  for (const [type, pending] of Object.entries(observation.pending)) byType[type].pending = pending;
  for (const [type, ticks] of Object.entries(waitingTicks)) byType[type].waiting_agent_s = ticks * stepSeconds;
  const unfinished = [
    ...[...pendingRequests.values()].map(request => ({
      ...request, status: "pending", end_reason: result.end_reason, wait_reason: "entrance_occupied",
    })),
    ...observation.agents.map(({ id, type, request_tick, behavior, wait_reason }) => ({
      id, type, request_tick, status: "active", end_reason: result.end_reason, behavior, wait_reason,
    })),
  ];
  return {
    capacity: scenario.capacity,
    ticks: observation.tick,
    duration_s: observation.time_ns / 1e9,
    end_reason: result.end_reason,
    trace_sha256: digest.digest("hex"),
    by_type: byType,
    unfinished,
    box: {
      entered, released, cleared, peak_occupancy: peakOccupancy, peak_approach_queue: peakApproachQueue,
      all_requested_not_entered: byType.motorcycle.requested - entered,
      capacity_wait_agent_s: capacityWaitTicks * stepSeconds,
      mean_request_to_entry_s: entered ? entryLatencyTicks * stepSeconds / entered : null,
    },
    recovery,
  };
}

export function runCapacityExperiment({ seed = 42 } = {}) {
  const single = createCapacityScenario({ capacity: 1, seed });
  // The treatment changes only declared capacity. Reuse the realized demand and map.
  const double = {
    ...single, capacity: 2,
    manifest: { ...single.manifest, closed_loop: { ...single.manifest.closed_loop, capacity: 2 } },
  };
  return {
    experiment: single.manifest.closed_loop.experiment,
    scene_version: single.manifest.source.release,
    seed,
    step_ns: single.manifest.step_ns,
    demand_sha256: createHash("sha256").update(JSON.stringify(single.arrivals)).digest("hex"),
    runs: [measureScenario(single), measureScenario(double)],
  };
}
