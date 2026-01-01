// B-CAP (spec §6.4, "固定比例速度上限，加上簡單換道規則"): a speed cap at a fixed fraction of the ego's cruise speed, and a
// request for the first listed lane-change zone when the nearest leader ahead on the ego's lane is within range and slower than
// the cap. The core still does the car following and decides whether the lane change can start.
export const NAME = "B-CAP";
export const VERSION = "0.1.0";
// Task 8 brief, plan calls, assumed: the cap fraction and the leader range (centre-to-centre, along the ego's forward axis).
export const CAP_FRACTION = 0.8;
export const LEADER_RANGE_M = 30;

// The nearest object ahead on the ego's lane within LEADER_RANGE_M (objects come nearest first, ties by id).
function leaderOf(obs) {
  const lane = obs.ego.lane_id;
  if (typeof lane !== "string") return null;
  let best = null;
  for (const object of obs.objects) {
    const ahead = object.relative.position_m[0];
    if (object.lane_id !== lane || !(ahead > 0) || ahead > LEADER_RANGE_M) continue;
    if (best === null || ahead < best.relative.position_m[0]) best = object;
  }
  return best;
}

export function createPlanner() {
  return {
    name: NAME, version: VERSION,
    act(obs) {
      if (!obs?.ego || !obs.route) return null;
      const cap = CAP_FRACTION * obs.route.cruise_speed_mps;
      const action = { max_speed_mps: cap };
      const zone = obs.route.lane_change_options[0]?.zone_id;
      const leader = zone === undefined ? null : leaderOf(obs);
      if (leader && Math.hypot(...leader.velocity_mps) < cap) action.lane_change_zone_id = zone;
      return action;
    },
  };
}
