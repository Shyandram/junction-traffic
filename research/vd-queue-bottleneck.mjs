import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { indexIds, isId, isVector, requireValid } from "./road-map.mjs";

export function createVdQueueBottleneckAudit(arrivals, stepNs) {
  requireValid(Number.isSafeInteger(stepNs) && stepNs > 0, "Invalid queue audit timestep");
  indexIds(arrivals, "queue audit trip");
  requireValid(arrivals.every(row => Number.isSafeInteger(row.tick) && row.tick > 0 && isId(row.start_lane_id)),
    "Expected positive request ticks and entrance lanes for queue audit");
  const requests = new Map(arrivals.map(row => [row.id, row]));
  const schedule = arrivals.toSorted((a, b) => a.tick - b.tick);
  const entries = new Map([...new Set(arrivals.map(row => row.start_lane_id))].map(lane => [lane, {
    requested: 0, admitted: 0, pending: 0, maxPending: 0, firstPending: null, pendingSince: null,
    longest: 0, vehicleTicks: 0,
  }]));
  const spawned = new Set();
  const stopped = new Map();
  let latestStopped = new Map();
  let tick = 0, next = 0;
  const seconds = value => value * stepNs / 1e9;
  return {
    step({ observation, events }) {
      requireValid(observation.tick === tick + 1, "Queue audit requires consecutive steps starting at tick 1");
      tick++;
      while (schedule[next]?.tick <= tick) {
        const row = entries.get(schedule[next++].start_lane_id);
        row.requested++;
        row.pending++;
      }
      for (const { type, agent_id } of events) {
        if (type !== "spawn") continue;
        const request = requests.get(agent_id);
        requireValid(request && request.tick <= tick && !spawned.has(agent_id), "Unexpected spawn in queue audit");
        spawned.add(agent_id);
        const row = entries.get(request.start_lane_id);
        row.admitted++;
        row.pending--;
      }
      let totalPending = 0;
      for (const row of entries.values()) {
        requireValid(row.pending >= 0, "Negative entrance queue in VD audit");
        totalPending += row.pending;
        row.vehicleTicks += row.pending;
        row.maxPending = Math.max(row.maxPending, row.pending);
        if (row.pending) {
          row.firstPending ??= tick;
          row.pendingSince ??= tick;
          row.longest = Math.max(row.longest, tick - row.pendingSince + 1);
        } else row.pendingSince = null;
      }
      requireValid(totalPending === Object.values(observation.pending).reduce((sum, value) => sum + value, 0),
        "Entrance queue disagrees with core pending count");

      latestStopped = new Map();
      for (const agent of observation.agents) {
        const { id, lane_id, velocity_mps, wait_reason = "unclassified" } = agent;
        if (!requests.has(id) || agent.valid === false || !lane_id || !isVector(velocity_mps) ||
          velocity_mps.some(value => value !== 0)) continue;
        if (!stopped.has(lane_id)) stopped.set(lane_id, { ticks: 0, peak: 0, reasons: new Map() });
        const row = stopped.get(lane_id);
        const current = (latestStopped.get(lane_id) ?? 0) + 1;
        latestStopped.set(lane_id, current);
        row.ticks++;
        row.peak = Math.max(row.peak, current);
        const reason = wait_reason ?? "unclassified";
        row.reasons.set(reason, (row.reasons.get(reason) ?? 0) + 1);
      }
    },
    result() {
      return {
        measured_ticks: tick,
        by_entry_lane: Object.fromEntries([...entries].map(([lane, row]) => [lane, {
          requested: row.requested, admitted: row.admitted, pending_at_end: row.pending, max_pending: row.maxPending,
          queue_vehicle_seconds: seconds(row.vehicleTicks), first_pending_tick: row.firstPending,
          pending_since_tick: row.pendingSince, longest_nonempty_s: seconds(row.longest),
        }])),
        on_road_by_lane: Object.fromEntries([...stopped].map(([lane, row]) => [lane, {
          stopped_vehicle_seconds: seconds(row.ticks), max_stopped: row.peak, stopped_at_end: latestStopped.get(lane) ?? 0,
          stopped_by_reason_vehicle_seconds: Object.fromEntries([...row.reasons].map(([reason, ticks]) => [reason, seconds(ticks)])),
        }])),
      };
    },
  };
}

if (import.meta.main) {
  try {
    const [file] = process.argv.slice(2);
    requireValid(process.argv.length === 3, "Usage: node research/vd-queue-bottleneck.mjs <VD scenario manifest>");
    const scenario = await loadCorridorScenario(file);
    const world = new CorridorWorld();
    const audit = createVdQueueBottleneckAudit(scenario.arrivals, scenario.manifest.step_ns);
    world.reset(scenario);
    let step;
    do {
      step = world.step();
      audit.step(step);
    } while (!step.done);
    console.log(JSON.stringify({ source: scenario.manifest.source, window: scenario.manifest.generation?.window,
      step_ns: scenario.manifest.step_ns, ...audit.result() }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
