import { createHash } from "node:crypto";

import { createMergeStaging, screenStaging } from "./traffic-merge-staging.mjs";

// Comfort-speed approach when a heavy ramp vehicle may need the adjacent path.
// The corridor still controls entry and reserves the geometric conflict.
function guardAdjacentApproach(control, map, step) {
  const conflict = map.path_conflicts.find(row => row.id === "ankeng-final-drop-foes");
  const [[mainline], [ramp]] = conflict.paths;
  const rampTypes = new Set(conflict.vehicle_types[1]);
  const rampLookaheadM = 28;
  const approachDeceleration = 2;
  const entrySpeed = 2;
  let guardedSteps = 0;
  const guarded = new Set();
  return {
    actions(agents, tick) {
      const caps = control.actions(agents, tick);
      if (!agents.some(agent => agent.lane_id === ramp.lane_id && rampTypes.has(agent.type) &&
          agent.s_m >= ramp.start_s_m - rampLookaheadM && agent.s_m < ramp.end_s_m)) return caps;
      for (const agent of agents) {
        if (agent.lane_id !== mainline.lane_id || agent.s_m > mainline.start_s_m + 1e-8) continue;
        const gap = Math.max(0, mainline.start_s_m - agent.s_m);
        // Account for distance travelled during the speed-cap step itself.
        const stepDeceleration = approachDeceleration * step;
        const cap = Math.sqrt(entrySpeed ** 2 + 2 * approachDeceleration * gap + stepDeceleration ** 2) - stepDeceleration;
        if (cap >= Math.hypot(...agent.velocity_mps)) continue;
        caps.push({ agent_id: agent.id, max_speed_mps: cap });
        guardedSteps++;
        guarded.add(agent.id);
      }
      return caps;
    },
    result: tick => ({ ...control.result(tick), adjacent_guard_steps: guardedSteps, adjacent_guard_vehicles: guarded.size }),
  };
}

export function createAnkengFinalStaging(map, zone, drawbars, arrivals, step, mode) {
  const byLane = new Map(map.lanes.map(lane => [lane.id, lane]));
  const types = [...new Set(zone.approach_lane_ids.flatMap(lane => byLane.get(lane).allowed_types))];
  const screen = screenStaging(map, zone, zone.outlet_clearance_m, types, drawbars);
  const control = createMergeStaging(screen, step, "moving-ready-bounded", {
    typedEnvelope: true, guardOutletGap: true, recordHandoffs: true,
    cruiseSpeed: Math.max(...arrivals.map(row => row.desired_mps)), fixedEnvelope: mode === "fixed",
  });
  return { control: mode === "guarded" ? guardAdjacentApproach(control, map, step) : control,
    screenHash: createHash("sha256").update(JSON.stringify(screen)).digest("hex") };
}
