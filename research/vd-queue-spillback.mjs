import { CorridorWorld, corridorVehicleSpacing, loadCorridorScenario } from "./corridor-world.mjs";
import { isVector, requireValid } from "./road-map.mjs";
import { compileRoutes } from "./route-geometry.mjs";

const maxSpeedMps = 1;
const gapSlackM = 2;

export function createVdSpillbackTrace(map, entryFront) {
  requireValid(Number.isFinite(entryFront) && entryFront > 0, "Expected a positive common entrance front position");
  const build = compileRoutes(map);
  const lanes = new Map(map.lanes.map(({ id, successors }) => {
    const length = build([id]).length;
    const next = successors.length === 1 ? successors[0] : undefined;
    const link = next && build([id, next]).transitions[0];
    return [id, { length, next, connection: link ? link.exit - link.entry : 0 }];
  }));
  const mergeTarget = new Map((map.merge_zones ?? []).flatMap(zone =>
    zone.approach_lane_ids.map(lane => [lane, zone.target_lane_id])));
  const entries = new Map();

  function trace(entry, byLane) {
    let lane = entry;
    let index = 0;
    let chain = 0;
    const visited = new Set();
    const terminal = (reason, target = null) => ({ reason, lane_id: lane, merge_target_lane_id: target, chain });
    const rear = actor => actor.s_m - actor.length_m / 2;
    const first = byLane.get(lane)?.[0];
    if (!first || rear(first) > entryFront + corridorVehicleSpacing(first.type).gap_m + gapSlackM) {
      return terminal("no_entry_blocker");
    }
    for (;;) {
      const actor = byLane.get(lane)[index];
      if (visited.has(actor.id)) return terminal("cycle_in_trace");
      visited.add(actor.id);
      if (actor.lane_change) return terminal("lane_change");
      if (Math.hypot(...actor.velocity_mps) > maxSpeedMps) return terminal("moving_vehicle");
      chain++;
      const reason = actor.wait_reason;
      if (reason && reason !== "queue") {
        const target = reason === "merge_queue" || reason === "merge_yield" ? mergeTarget.get(lane) : undefined;
        return terminal(reason, target ?? null);
      }
      const front = actor.s_m + actor.length_m / 2;
      const adjacent = byLane.get(lane)[index + 1];
      const { length, next, connection } = lanes.get(lane);
      const leader = adjacent ?? (next && byLane.get(next)?.[0]);
      const leaderRear = leader ? rear(leader) + (adjacent ? 0 : length + connection) : Infinity;
      if (leaderRear - front > corridorVehicleSpacing(actor.type).gap_m + gapSlackM) return terminal("queue_gap");
      if (adjacent) index++;
      else {
        lane = next;
        index = 0;
      }
    }
  }

  return {
    sample(tick, agents, pendingByLane) {
      const entrances = [...pendingByLane].filter(([, pending]) => pending > 0);
      if (!entrances.length) return;
      const byLane = new Map();
      for (const agent of agents) {
        if (agent.valid === false || !lanes.has(agent.lane_id) || !Number.isFinite(agent.s_m) ||
          !Number.isFinite(agent.length_m) || agent.length_m <= 0 || !isVector(agent.velocity_mps)) continue;
        if (!byLane.has(agent.lane_id)) byLane.set(agent.lane_id, []);
        byLane.get(agent.lane_id).push(agent);
      }
      for (const rows of byLane.values()) rows.sort((a, b) => a.s_m - b.s_m);
      for (const [entry] of entrances) {
        requireValid(lanes.has(entry), "Unknown entrance in queue trace");
        const { reason, lane_id, merge_target_lane_id, chain } = trace(entry, byLane);
        if (!entries.has(entry)) entries.set(entry, { pending_samples: 0, traced_to_merge_samples: 0, terminals: new Map() });
        const row = entries.get(entry);
        row.pending_samples++;
        if (merge_target_lane_id !== null) row.traced_to_merge_samples++;
        const key = JSON.stringify([reason, lane_id, merge_target_lane_id]);
        if (!row.terminals.has(key)) {
          row.terminals.set(key, { reason, lane_id, merge_target_lane_id, samples: 0, first_tick: tick, max_vehicles: 0 });
        }
        const group = row.terminals.get(key);
        group.samples++;
        group.max_vehicles = Math.max(group.max_vehicles, chain);
      }
    },
    result() {
      return { max_speed_mps: maxSpeedMps, gap_slack_m: gapSlackM, entry_front_m: entryFront,
        by_entry_lane: Object.fromEntries([...entries].map(([lane, { terminals, ...row }]) => [lane, {
          ...row, by_terminal: [...terminals.values()],
        }])) };
    },
  };
}

if (import.meta.main) {
  try {
    requireValid(process.argv.length === 3, "Usage: node research/vd-queue-spillback.mjs <VD scenario manifest>");
    const scenario = await loadCorridorScenario(process.argv[2]);
    const { generation, source, step_ns } = scenario.manifest;
    const sampleEvery = 1e9 / step_ns;
    requireValid(Number.isSafeInteger(sampleEvery) && sampleEvery > 0, "Scenario timestep must divide one second");
    const start = (generation.scoring_start_minute_index - generation.window.start_minute_index) * 60 * sampleEvery;
    requireValid(Number.isSafeInteger(start) && start >= 0, "Expected a VD scoring window");
    const trace = createVdSpillbackTrace(scenario.map, generation.entry_front_s_m);
    const entrances = [...new Set(scenario.arrivals.map(row => row.start_lane_id))];
    const world = new CorridorWorld();
    world.reset(scenario);
    let step;
    do {
      step = world.step();
      const { tick, agents } = step.observation;
      if (tick >= start && !step.done && tick % sampleEvery === 0) {
        trace.sample(tick, agents, new Map(entrances.map(lane => [lane, world.pendingAt(lane)])));
      }
    } while (!step.done);
    console.log(JSON.stringify({ source, step_ns, score_start_tick: start, sampling_period_s: 1, ...trace.result() }, null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
