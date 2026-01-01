import { isVector, requireValid } from "./road-map.mjs";

const ROTATION_GAP_M = 1e-7;
const SUPPORT_EPS = 1e-10;
const MAX_ADVANCES = 256;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

function compile(body, label) {
  requireValid(isVector(body?.position_m) && isVector(body.velocity_mps), `${label} requires finite position_m and velocity_mps`);
  const { position_m, velocity_mps, yaw_rad, yaw_rate_rad_s = 0, length_m, width_m, height_m } = body;
  requireValid(Number.isFinite(yaw_rad) && Number.isFinite(yaw_rate_rad_s), `${label} requires finite yaw_rad and yaw_rate_rad_s`);
  for (const [key, value] of Object.entries({ length_m, width_m, height_m })) {
    requireValid(Number.isFinite(value) && value > 0, `${label} requires positive finite ${key}`);
  }
  const half = [length_m / 2, width_m / 2];
  return { position_m, velocity_mps, yaw_rad, yaw_rate_rad_s, height_m, half, radius: Math.hypot(...half) };
}

function pose(body, seconds) {
  const yaw = body.yaw_rad + body.yaw_rate_rad_s * seconds;
  const u = [Math.cos(yaw), Math.sin(yaw)];
  return { ...body, axes: [u, [-u[1], u[0]]], center: body.position_m.map((value, i) => value + body.velocity_mps[i] * seconds) };
}

function extent({ axes, half }, normal) {
  return Math.abs(dot(axes[0], normal)) * half[0] + Math.abs(dot(axes[1], normal)) * half[1];
}

function crossingInterval(projected, speed, min, max) {
  if (speed === 0) return projected >= min && projected <= max ? [-Infinity, Infinity] : null;
  const from = (min - projected) / speed, until = (max - projected) / speed;
  return [Math.min(from, until), Math.max(from, until)];
}

function axisSeparations(a, b) {
  const delta = b.center.map((value, i) => value - a.center[i]);
  const relativeVelocity = b.velocity_mps.map((value, i) => value - a.velocity_mps[i]);
  return [...a.axes, ...b.axes].map(axis => {
    const along = dot(delta, axis);
    const normal = axis.map(value => (along < 0 ? -value : value) || 0);
    const gap = Math.abs(along) - extent(a, axis) - extent(b, axis);
    const closing = -dot(relativeVelocity, normal);
    return { gap, normal, closing };
  });
}

function mostSeparated(axes) {
  return axes.reduce((best, axis) => axis.gap > best.gap || axis.gap === best.gap && axis.closing > best.closing ? axis : best);
}

function tangentSpan(body, normal, tangent, side) {
  let low = dot(body.center, tangent), high = low;
  for (const [i, axis] of body.axes.entries()) {
    const alongNormal = dot(axis, normal);
    const alongTangent = body.half[i] * dot(axis, tangent);
    if (Math.abs(alongNormal) <= SUPPORT_EPS) {
      low -= Math.abs(alongTangent);
      high += Math.abs(alongTangent);
    } else {
      const tip = Math.sign(alongNormal) * side * alongTangent;
      low += tip;
      high += tip;
    }
  }
  return [low, high];
}

function witness(a, b, normal) {
  const tangent = [-normal[1], normal[0]];
  const aPlane = dot(a.center, normal) + extent(a, normal);
  const bPlane = dot(b.center, normal) - extent(b, normal);
  const plane = (aPlane + bPlane) / 2;
  const [aLow, aHigh] = tangentSpan(a, normal, tangent, 1);
  const [bLow, bHigh] = tangentSpan(b, normal, tangent, -1);
  const low = Math.max(aLow, bLow), high = Math.min(aHigh, bHigh);
  const bottom = Math.max(a.center[2], b.center[2]);
  const top = Math.min(a.center[2] + a.height_m, b.center[2] + b.height_m);
  const point = along => [plane * normal[0] + along * tangent[0], plane * normal[1] + along * tangent[1], (bottom + top) / 2];
  return { point: point((low + high) / 2), endpoints: low <= high ? [point(low), point(high)] : [] };
}

function closingWitness(a, b, normal, contact) {
  const speedAt = (body, [x, y]) => dot(body.velocity_mps, normal) + body.yaw_rate_rad_s *
    ((x - body.center[0]) * normal[1] - (y - body.center[1]) * normal[0]);
  return [contact.point, ...contact.endpoints].find(point => speedAt(b, point) - speedAt(a, point) < -SUPPORT_EPS);
}

function supportsSeparating(a, b, normal) {
  const tangent = [-normal[1], normal[0]];
  const speedAt = (body, along) => dot(body.velocity_mps, normal) - body.yaw_rate_rad_s * (along - dot(body.center, tangent));
  const first = tangentSpan(a, normal, tangent, 1), second = tangentSpan(b, normal, tangent, -1);
  return Math.min(...second.map(along => speedAt(b, along))) - Math.max(...first.map(along => speedAt(a, along))) > SUPPORT_EPS;
}

function linearWindow(a, b, first, second, durationS, vertical, strict = false) {
  const delta = b.position_m.map((value, i) => value - a.position_m[i]);
  const velocity = b.velocity_mps.map((value, i) => value - a.velocity_mps[i]);
  let from = Math.max(0, vertical[0]), until = Math.min(durationS, vertical[1]);
  for (const axis of [...first.axes, ...second.axes]) {
    const reach = extent(first, axis) + extent(second, axis);
    const distance = dot(delta, axis), relative = dot(velocity, axis);
    if (strict && relative === 0 && Math.abs(distance) >= reach - SUPPORT_EPS) return null;
    const window = crossingInterval(distance, relative, -reach, reach);
    if (!window) return null;
    from = Math.max(from, window[0]);
    until = Math.min(until, window[1]);
  }
  if (from > until || until <= vertical[0] || from >= vertical[1]) return null;
  return [from, until];
}

function linearImpact(a, b, durationS, vertical) {
  const first = pose(a, 0), second = pose(b, 0);
  const window = linearWindow(a, b, first, second, durationS, vertical);
  if (!window) return null;
  const [from, until] = window;
  const atA = from === 0 ? first : pose(a, from), atB = from === 0 ? second : pose(b, from);
  const { gap, normal, closing } = mostSeparated(axisSeparations(atA, atB));
  if (from === 0 && gap >= -SUPPORT_EPS && (closing <= SUPPORT_EPS || until === 0 && durationS > 0)) return null;
  return { time_s: from, normal_xy: normal, position_m: witness(atA, atB, normal).point };
}

function rotatingImpact(a, b, durationS, vertical) {
  let time = Math.max(0, vertical[0]);
  const end = Math.min(durationS, vertical[1]);
  if (time > end || end <= vertical[0] || time >= vertical[1]) return null;
  const angularBound = Math.abs(a.yaw_rate_rad_s) * a.radius + Math.abs(b.yaw_rate_rad_s) * b.radius;
  const velocityBound = angularBound + Math.hypot(b.velocity_mps[0] - a.velocity_mps[0], b.velocity_mps[1] - a.velocity_mps[1]);
  for (let advance = 0; advance < MAX_ADVANCES && time <= end && time < vertical[1]; advance++) {
    const atA = pose(a, time), atB = pose(b, time);
    const axes = axisSeparations(atA, atB);
    const { gap, normal, closing } = mostSeparated(axes);
    const closureBound = closing + angularBound;
    if (gap > 0 && (closureBound <= 0 || gap > (end - time) * closureBound)) return null;
    if (gap <= ROTATION_GAP_M) {
      const contact = witness(atA, atB, normal);
      const point = closingWitness(atA, atB, normal, contact);
      const openingAxis = axes.some(axis => axis.gap >= -ROTATION_GAP_M && supportsSeparating(atA, atB, axis.normal));
      if (point && !openingAxis) return { time_s: time, normal_xy: normal, position_m: point };
      // A separating/tangent near-contact can clear and recontact later in the same sweep.
      time += ROTATION_GAP_M / velocityBound;
      continue;
    }
    // This axis stays separating until translation and the maximum rotational support motion close its gap.
    const next = time + gap / closureBound;
    if (next <= time) return null;
    time = next;
  }
  return null;
}

/** Earliest planar OBB impact during constant xyz velocity and yaw rate. Position z is the body base.
 * Translation uses continuous SAT. Rotating sweeps resolve to a 0.1 micrometre gap tolerance
 * with at most 256 advances. Extremely shallow grazing contacts can remain unresolved.
 */
function verticalWindow(a, b) {
  const deltaZ = b.position_m[2] - a.position_m[2];
  const speedZ = b.velocity_mps[2] - a.velocity_mps[2];
  if (speedZ === 0 && (deltaZ <= -b.height_m || deltaZ >= a.height_m)) return null;
  return crossingInterval(deltaZ, speedZ, -b.height_m, a.height_m);
}

export function sweptImpactContact(first, second, durationS) {
  requireValid(Number.isFinite(durationS) && durationS >= 0, "Expected a finite nonnegative sweep duration");
  const a = compile(first, "First impact body"), b = compile(second, "Second impact body");
  const vertical = verticalWindow(a, b);
  if (!vertical) return null;
  return !a.yaw_rate_rad_s && !b.yaw_rate_rad_s ? linearImpact(a, b, durationS, vertical) : rotatingImpact(a, b, durationS, vertical);
}

/** Endpoint times of the positive-overlap interval for fixed orientations. */
export function sweptLinearOverlapWindow(first, second, durationS) {
  requireValid(Number.isFinite(durationS) && durationS >= 0, "Expected a finite nonnegative sweep duration");
  const a = compile(first, "First impact body"), b = compile(second, "Second impact body");
  requireValid(!a.yaw_rate_rad_s && !b.yaw_rate_rad_s, "Linear overlap requires fixed orientations");
  const vertical = verticalWindow(a, b);
  return vertical && linearWindow(a, b, pose(a, 0), pose(b, 0), durationS, vertical, true);
}
