import { CorridorWorld, loadCorridorScenario } from "./corridor-world.mjs";
import { requireValid } from "./road-map.mjs";
import { isCannotStopEvent } from "./corridor-overrun.mjs"; // R28: safety_brake ("pre-g27") or an overrun ("off")

export function auditVdSafetyBrakes(scenario) {
  const dt = scenario.manifest.step_ns / 1e9;
  const mergeByApproach = new Map((scenario.map.merge_zones ?? []).flatMap(zone =>
    zone.approach_lane_ids.map(lane => [lane, zone.target_lane_id])));
  const lastEntry = new Map();
  const groups = new Map();
  const world = new CorridorWorld();
  world.reset(scenario);
  let step;
  let total_events = 0;
  do {
    step = world.step();
    for (const event of step.events) {
      if (event.type === "merge_zone_enter") lastEntry.set(event.target_lane_id, event);
    }
    for (const event of step.events) {
      if (!isCannotStopEvent(event)) continue;
      total_events++;
      const { reason, lane_id, s_m, agent_id, tick } = event;
      // an overrun ("off") carries its capability and removes no travel (it brakes at capability and advances physically)
      const brakingLimit = event.braking_limit_mps2 ?? event.capability_mps2;
      const removed = event.type === "safety_brake" ? event.planned_travel_m - event.allowed_travel_m : 0;
      const location = lane_id ?? event.movement_id ?? `${event.from_lane_id}->${event.to_lane_id}`;
      const key = JSON.stringify([reason, location]);
      if (!groups.has(key)) groups.set(key, { reason, location, agents: new Set(), events: 0,
        same_tick_other_merge_entry: 0, previous_tick_other_merge_entry: 0, beyond_braking_limit: 0,
        min_s_m: Infinity, max_s_m: -Infinity, travel_removed: [], max_deceleration_mps2: 0 });
      const group = groups.get(key);
      const deceleration = -step.applied_actions[agent_id].acceleration_mps2;
      const entry = reason === "merge_queue" ? lastEntry.get(mergeByApproach.get(lane_id)) : undefined;
      group.agents.add(agent_id);
      group.events++;
      if (entry && entry.agent_id !== agent_id && entry.tick === tick) group.same_tick_other_merge_entry++;
      if (entry && entry.agent_id !== agent_id && entry.tick === tick - 1) group.previous_tick_other_merge_entry++;
      if (deceleration > brakingLimit + 1e-7) group.beyond_braking_limit++;
      group.min_s_m = Math.min(group.min_s_m, s_m);
      group.max_s_m = Math.max(group.max_s_m, s_m);
      group.travel_removed.push(removed);
      group.max_deceleration_mps2 = Math.max(group.max_deceleration_mps2, deceleration);
    }
  } while (!step.done);
  return { source: scenario.manifest.source, step_s: dt, measured_ticks: step.observation.tick, total_events,
    groups: [...groups.values()].map(({ agents, travel_removed, ...group }) => {
      const ordered = travel_removed.toSorted((a, b) => a - b);
      return { ...group, distinct_vehicles: agents.size,
        removed_travel_p50_m: ordered[Math.ceil(ordered.length / 2) - 1],
        removed_travel_p90_m: ordered[Math.ceil(ordered.length * 0.9) - 1], removed_travel_max_m: ordered.at(-1) };
    }).sort((a, b) => b.events - a.events) };
}

if (import.meta.main) {
  try {
    requireValid(process.argv.length === 3, "Usage: node research/vd-safety-brake-audit.mjs <VD scenario manifest>");
    console.log(JSON.stringify(auditVdSafetyBrakes(await loadCorridorScenario(process.argv[2])), null, 2));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
