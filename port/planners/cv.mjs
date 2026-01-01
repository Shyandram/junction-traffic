// B-CV (spec §6.4, "定速（下限檢查）"): constant velocity at L0. The speed cap is fixed at the ego's first observation and held
// for the whole episode. Coordinator ruling (Tasks 7+8 review): the cap is the ego's speed at its first observation when that
// speed is above 0 (mode "first_speed"); an ego that enters at rest holds its route cruise_speed_mps instead (mode
// "cruise_at_rest"), because a cap of 0 never leaves the start and checks nothing. In that mode B-CV can coincide with the
// reference, which the report shows per template (planner_modes).
export const NAME = "B-CV";
export const VERSION = "0.2.0";

export function createPlanner() {
  let cap = null, mode = null;
  return {
    name: NAME, version: VERSION,
    get mode() { return mode; },
    act(obs) {
      if (cap === null && obs?.ego && obs.route) {
        if (obs.ego.speed_mps > 0) [cap, mode] = [obs.ego.speed_mps, "first_speed"];
        else [cap, mode] = [obs.route.cruise_speed_mps, "cruise_at_rest"];
      }
      return cap === null ? null : { max_speed_mps: cap };
    },
  };
}
