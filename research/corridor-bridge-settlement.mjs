import { isId, requireValid } from "./road-map.mjs";

const positive = value => Number.isFinite(value) && value > 0;

// Quasi-static longitudinal profile of a level panel. Chainage follows the undamaged centerline.
// z(s) = offset * sin²(π(s - from) / length), so the joints remain at grade.
export function compileBridgeSettlement({
  id, lane_id, from_s_m: from, to_s_m: to, posted_speed_mps: posted, vertical_accel_limit_mps2: limit,
  closure_offset_m: closure,
}, peak_offset_m) {
  requireValid(isId(id) && isId(lane_id) && Number.isFinite(from) && from >= 0 && Number.isFinite(to) && to > from,
    "Invalid bridge settlement geometry");
  requireValid([posted, limit, closure].every(positive), "Invalid bridge settlement thresholds");
  requireValid(Number.isFinite(peak_offset_m), "Invalid bridge settlement offset");
  const frequency = Math.PI / (to - from);
  const signed_curvature = 2 * peak_offset_m * frequency ** 2;
  const peak_curvature_per_m = Math.abs(signed_curvature);
  requireValid(Number.isFinite(peak_curvature_per_m), "Invalid bridge settlement curvature");
  const depth = Math.abs(peak_offset_m);
  const cap = Math.sqrt(limit / peak_curvature_per_m);
  const effect = depth >= closure ? "closed" : cap < posted ? "restricted" : "reported";
  const road_incident = {
    id, kind: "bridge_failure", lane_ids: [lane_id], effect,
    lane_ranges: [{ lane_id, from_s_m: from, to_s_m: to }],
    ...(effect === "restricted" && { speed_limit_mps: cap }),
    measurements: { surface_offset_m: depth },
  };
  return { peak_offset_m, peak_curvature_per_m, road_incident, sample(chainage_m) {
    requireValid(Number.isFinite(chainage_m), "Invalid bridge settlement chainage");
    if (chainage_m < from || chainage_m > to) return { offset_m: 0, grade: 0, curvature_per_m: 0 };
    const phase = frequency * (chainage_m - from);
    return { offset_m: peak_offset_m * Math.sin(phase) ** 2, grade: peak_offset_m * frequency * Math.sin(2 * phase),
      curvature_per_m: signed_curvature * Math.cos(2 * phase) };
  } };
}
