// B-EVENT (G32 v0.3 Task 10a): the scripted event policy. For the matrix cells where the ego is the event party, the event is the
// ego's action: a hard brake (`acceleration_mps2`), an acceleration into a stopped car (`target_speed_mps`). The script lives in the
// build (`build.eventScript`: [{ from_tick, to_tick | null, action }], world ticks, to_tick inclusive); outside the script the
// ego is left to the core's rule layer (the empty action, as B-RULE). A build without a script makes B-EVENT equal to B-RULE.
// The policy counts its own calls: call n is the action for world tick (ego entry tick + n), because the episode's tick 0 is the
// tick the ego spawned and the ego spawns on its entry tick when the road is free (port/native-backend.mjs reset()).
export const NAME = "B-EVENT";
export const VERSION = "0.1.0";

export function createPlanner({ build = null } = {}) {
  const script = build?.eventScript ?? [];
  const entryTick = build?.ego?.entryTick ?? 0;
  let calls = 0;
  return {
    name: NAME, version: VERSION,
    act(obs) {
      calls += 1;
      if (!obs?.ego) return null;
      const tick = entryTick + calls;
      const row = script.find(item => tick >= item.from_tick && (item.to_tick === null || tick <= item.to_tick));
      return row ? structuredClone(row.action) : null;
    },
  };
}
