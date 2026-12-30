// Plan call, assumed: below this the ego counts as stopped. A reporting threshold only; nothing in the run depends on it.
const STOPPED_MPS = 0.01;

// Follows the ego through the frames of one run: spawn and exit ticks, its last observed row and speed, how long it has been
// stopped and its last wait reason. It reads the frames and never writes to them.
export function createEgoTracker(built, egoId = built.ego?.id ?? "ego") {
  let spawnTick = null, exitTick = null, last = null, lastSpeed = null, stoppedTicks = 0, lastWaitReason = null;
  return {
    observe(frame, tick) {
      if (spawnTick === null && frame.events.some(event => event.type === "spawn" && event.agent_id === egoId)) spawnTick = tick;
      if (exitTick === null && frame.boundary?.exited.some(row => row.id === egoId)) exitTick = tick;
      const ego = frame.observation.agents.find(agent => agent.id === egoId);
      if (ego) {
        last = ego;
        // Observation agents carry a velocity vector, not a scalar speed.
        lastSpeed = Math.hypot(...ego.velocity_mps);
        stoppedTicks = lastSpeed < STOPPED_MPS ? stoppedTicks + 1 : 0;
        if (ego.wait_reason) lastWaitReason = ego.wait_reason;
      }
    },
    get spawnTick() { return spawnTick; },
    get exitTick() { return exitTick; },
    // The trip outcome when the run stops at `endTick` (the scenario duration for runBuild).
    summary(endTick = built.limits.durationTicks) {
      const base = { spawnTick, exitTick, tripTicks: exitTick === null ? null : exitTick - built.ego.entryTick };
      if (exitTick !== null) return { ...base, outcome: "exited", reason: null };
      if (spawnTick === null) {
        return { ...base, outcome: "not_spawned", reason: `the ego was still waiting to enter when the run ended at tick ` +
          `${endTick} (requested at ${built.ego.entryTick})` };
      }
      const where = last === null ? "no observed pose" : `${last.lane_id ?? "a movement"}` +
        `${Number.isFinite(last.s_m) ? ` at s ${last.s_m.toFixed(2)} m` : ""} at position ` +
        `${last.position_m.map(value => value.toFixed(1)).join(", ")}, ${lastSpeed.toFixed(2)} m/s`;
      return { ...base, outcome: "scenario_ended", reason: `the run ended at tick ${endTick} with the ego on ${where}, ` +
        `stopped for the last ${stoppedTicks} ticks; last wait reason: ${lastWaitReason ?? "none"}` };
    },
  };
}
