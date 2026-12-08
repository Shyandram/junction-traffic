// Self check of an export: how far do the exported actor positions sit from the lane centres of the exported .xodr?
import { nearestOnPolyline, parseXodr, sampleLanes } from "./xodr-sample.mjs";

export const LANE_FIT_TOL_M = 0.25; // [assumption] slack beyond half a lane width: vehicle-centre lateral wander and 1 m centreline sampling chord error

export function checkOnLanes(xodrText, traj, step = 0.5) {
  const lanes = sampleLanes(parseXodr(xodrText), step);
  let n = 0, inside = 0, worst = 0, worstId = null, nonVehicle = 0;
  for (const t of traj.ticks) for (const r of t.a) {
    if (traj.actors[r[0]].type === "pedestrian") { nonVehicle++; continue; }
    let best = { d: Infinity, width: 3 };
    for (const lane of lanes) {
      const q = nearestOnPolyline(lane.centre, [r[1], r[2]]);
      if (q.d < best.d) best = q;
    }
    n++;
    const excess = best.d - best.width / 2;
    if (excess <= LANE_FIT_TOL_M) inside++;
    if (excess > worst) { worst = excess; worstId = r[0]; }
  }
  return { samples: n, within_half_width_plus_tol: inside, tolerance_m: LANE_FIT_TOL_M, worst_excess_m: +Math.max(worst, 0).toFixed(4), worst_actor: worstId, pedestrians_skipped: nonVehicle };
}
