// Corner geometry for the junction handles (design section 4.4). Between every two neighbouring arms of a junction there is one
// corner: the kerb arc that joins the kerb lines of the two roads. The scenario stores the lane-centre radius r of the turn
// (studio/builder/network.mjs); the kerb of a right turn lies half a lane width inside it, so kerb radius R = r - width / 2.
// The arc drawn here is a picture of that choice. The compiler decides whether the turn really fits.
import { DEFAULTS } from "../../builder/scenario.mjs";
import { dist } from "./builder-geom.js";
import { cornerKey } from "./builder-edit.js";
import { junctionAt, nodeArms, nodeById, roadById, roadHalfWidth } from "./builder-model.js";

export const MIN_RADIUS_M = 1;
export const MAX_HANDLE_RADIUS_M = 60;
const MIN_ANGLE = 0.05;

const unit = ([x, y]) => { const length = Math.hypot(x, y) || 1; return [x / length, y / length]; };
const sub = (a, b) => [a[0] - b[0], a[1] - b[1]];
const add = (a, b, k = 1) => [a[0] + b[0] * k, a[1] + b[1] * k];
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

export const kerbRadius = (centreRadius, laneWidth) => Math.max(0.1, centreRadius - laneWidth / 2);
export const centreRadius = (kerb, laneWidth) => kerb + laneWidth / 2;

// The radius the compiler will use for the turn from road `a` to road `b`, and whether the user set it (false: the 假設 default).
export function cornerRadiusOf(doc, nodeId, a, b) {
  const junction = junctionAt(doc, nodeId);
  const own = junction?.corner_radii?.[cornerKey(a, b)] ?? junction?.corner_radii?.[cornerKey(b, a)];
  if (own !== undefined) return { radius: own, explicit: true, source: "corner" };
  if (junction?.corner_radius_m !== undefined) return { radius: junction.corner_radius_m, explicit: true, source: "junction" };
  return { radius: DEFAULTS.corner_radius_m.value, explicit: false, source: "default" };
}

// Kerb arc points from tangent point t1 to t2 around `centre`, the short way.
function arcPoints(centre, t1, t2, steps = 16) {
  const a1 = Math.atan2(t1[1] - centre[1], t1[0] - centre[0]);
  let delta = Math.atan2(t2[1] - centre[1], t2[0] - centre[0]) - a1;
  while (delta > Math.PI) delta -= 2 * Math.PI;
  while (delta < -Math.PI) delta += 2 * Math.PI;
  const radius = dist(centre, t1);
  return Array.from({ length: steps + 1 }, (_, i) => [centre[0] + radius * Math.cos(a1 + delta * i / steps), centre[1] + radius * Math.sin(a1 + delta * i / steps)]);
}

// Corners of a junction, one for each pair of neighbouring arms that turns less than 180 degrees (counter-clockwise from arm a to
// arm b: the right turn from a to b in right-hand traffic).
export function junctionCorners(doc, nodeId) {
  const node = nodeById(doc, nodeId);
  const arms = nodeArms(doc, nodeId);
  if (!node || arms.length < 2) return [];
  const origin = [node.x, node.y];
  const corners = [];
  for (let i = 0; i < arms.length; i++) {
    const a = arms[i], b = arms[(i + 1) % arms.length];
    if (a.road === b.road) continue;
    const phi = (((b.bearing - a.bearing) % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
    if (phi < MIN_ANGLE || phi > Math.PI - MIN_ANGLE) continue;
    const roadA = roadById(doc, a.road), roadB = roadById(doc, b.road);
    const da = unit(sub(a.points[1], a.points[0])), db = unit(sub(b.points[1], b.points[0]));
    const nA = [-da[1], da[0]], nB = [-db[1], db[0]];
    const startA = add(origin, nA, roadHalfWidth(roadA)), startB = add(origin, nB, -roadHalfWidth(roadB));
    const cross = da[0] * db[1] - da[1] * db[0];
    const p = ((startB[0] - startA[0]) * db[1] - (startB[1] - startA[1]) * db[0]) / cross;
    const corner = add(startA, da, p);
    const { radius, explicit, source } = cornerRadiusOf(doc, nodeId, a.road, b.road);
    const width = roadA.lane_width_m ?? DEFAULTS.lane_width_m.value;
    const kerb = kerbRadius(radius, width);
    const half = phi / 2;
    const tangent = kerb / Math.tan(half);
    const bisector = unit(add(da, db));
    const centre = add(corner, bisector, kerb / Math.sin(half));
    const t1 = add(corner, da, tangent), t2 = add(corner, db, tangent);
    corners.push({ key: cornerKey(a.road, b.road), roads: [a.road, b.road], node: nodeId, phi, corner, bisector, radius, explicit, source, laneWidth: width,
      kerb, tangent, centre, tangentPoints: [t1, t2], arc: arcPoints(centre, t1, t2), handle: add(centre, bisector, -kerb) });
  }
  return corners;
}

// The lane-centre radius that puts the corner's handle at `point` (a world point, usually the pointer): the kerb arc's midpoint
// lies R * (1 / sin(phi / 2) - 1) from the corner point along the bisector.
export function radiusFromHandle(corner, point, { min = MIN_RADIUS_M, max = MAX_HANDLE_RADIUS_M } = {}) {
  const along = dot(sub(point, corner.corner), corner.bisector);
  const kerb = Math.max(0, along) / (1 / Math.sin(corner.phi / 2) - 1);
  return Math.round(Math.min(max, Math.max(min, centreRadius(kerb, corner.laneWidth))) * 10) / 10;
}
