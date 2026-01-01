import { isId, isVector, requireValid } from "./road-map.mjs";

const pavementZTolerance = 0.125;
const positive = value => Number.isFinite(value) && value > 0;
const nonnegative = value => Number.isFinite(value) && value >= 0;

// A prescribed final deposit, uniform along its chainage range, with a triangular transverse profile.
// The crest starts shoulder_setback_m outside the pavement and thickness decays inward at depth_gradient.
// Solve runout from volume = 0.5 * depth_gradient * length * runout².
export function compileLandslideDeposit({ id: laneId, centerline_m, width_m: width }, {
  id, from_s_m: from, to_s_m: to, side = "right", volume_m3: volume, depth_gradient: gradient, shoulder_setback_m: setback,
  obstruction_depth_m: obstructionDepth, minimum_center_clearance_m: clearance, grip_scale, restricted_speed_mps: speed,
}) {
  requireValid(isId(laneId) && positive(width) && Array.isArray(centerline_m) && centerline_m.length === 2 &&
    [...centerline_m].every(isVector), "Invalid landslide lane geometry");
  const [[x, y, z], [endX, endY, endZ]] = centerline_m;
  const dx = endX - x, dy = endY - y;
  const laneLength = Math.hypot(dx, dy);
  requireValid(positive(laneLength) && (dx === 0 || dy === 0) && z === endZ,
    "Landslide deposits require a level, axis-aligned lane segment");
  requireValid(nonnegative(from) && Number.isFinite(to) && to > from && to <= laneLength, "Invalid landslide chainage");
  requireValid(isId(id) && ["right", "left"].includes(side) && nonnegative(volume) && nonnegative(setback) &&
    [gradient, obstructionDepth, clearance, grip_scale, speed].every(positive) && clearance <= width && grip_scale <= 1,
  "Invalid landslide deposit");

  const span = to - from;
  const runout_width_m = Math.sqrt(2 * volume / (gradient * span));
  const toe = runout_width_m - setback;
  const clipPavement = value => Math.min(width, Math.max(0, value));
  const paved_width_m = clipPavement(toe);
  const obstructed_width_m = clipPavement(toe - obstructionDepth / gradient);
  const centered_clear_width_m = Math.max(0, width - 2 * obstructed_width_m);
  const depth = gradient * Math.max(0, toe);
  requireValid(Number.isFinite(runout_width_m) && Number.isFinite(depth), "Invalid landslide deposit dimensions");
  const farEdgeDepth = Math.max(0, depth - gradient * paved_width_m);
  const pavement_volume_m3 = span * paved_width_m * (depth * 0.5 + farEdgeDepth * 0.5);
  const geometry = { runout_width_m, paved_width_m, obstructed_width_m, centered_clear_width_m, pavement_volume_m3 };
  if (paved_width_m === 0) return { ...geometry, road_incident: null, surface_patch: null };

  // The remaining width is edge-connected. The fixed centerline can use only the centered clearance.
  const restricted = centered_clear_width_m + 1e-9 >= clearance;
  const road_incident = { id, kind: "landslide", effect: restricted ? "restricted" : "closed", lane_ids: [laneId],
    lane_ranges: [{ lane_id: laneId, from_s_m: from, to_s_m: to }], ...(restricted && { speed_limit_mps: speed }),
    measurements: { debris_depth_m: depth, debris_volume_m3: volume, remaining_width_m: width - obstructed_width_m } };
  const ux = dx / laneLength, uy = dy / laneLength;
  const sideSign = side === "left" ? 1 : -1;
  const point = (s, inward) => {
    const lateral = sideSign * (width / 2 - inward);
    return [x + ux * s - uy * lateral, y + uy * s + ux * lateral];
  };
  const first = point(from, 0);
  const opposite = point(to, paved_width_m);
  const surface_patch = { id: `${id}:deposit`, kind: "other", grip_scale,
    min_m: [...first.map((coordinate, axis) => Math.min(coordinate, opposite[axis])), z - pavementZTolerance],
    max_m: [...first.map((coordinate, axis) => Math.max(coordinate, opposite[axis])), z + pavementZTolerance] };
  return { ...geometry, road_incident, surface_patch };
}
