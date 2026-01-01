export function footprint({ id, position_m: [x, y], yaw_rad, length_m, width_m }) {
  const halfLength = length_m / 2;
  const halfWidth = width_m / 2;
  return { id, x, y, ux: Math.cos(yaw_rad), uy: Math.sin(yaw_rad), halfLength, halfWidth,
    radius: Math.hypot(halfLength, halfWidth) };
}

function extent(body, nx, ny) {
  return body.halfLength * Math.abs(nx * body.ux + ny * body.uy) + body.halfWidth * Math.abs(ny * body.ux - nx * body.uy);
}

export function footprintsOverlap(a, b) {
  const dx = b.x - a.x;
  const dy = b.y - a.y;
  if (dx ** 2 + dy ** 2 >= (a.radius + b.radius) ** 2) return false;
  const overlaps = (nx, ny) => Math.abs(dx * nx + dy * ny) < extent(a, nx, ny) + extent(b, nx, ny) - 1e-8;
  return overlaps(a.ux, a.uy) && overlaps(-a.uy, a.ux) && overlaps(b.ux, b.uy) && overlaps(-b.uy, b.ux);
}

/** Sweep an oriented body independently over each straight span of a compiled route in the XY plane. */
export function sweptPlanarFootprints(route, shape, { start_s_m = 0, end_s_m = route.length, padding_m = 0 } = {}) {
  const result = [];
  for (const { offset, segment } of route.parts) {
    for (const span of segment.spans) {
      const start = Math.max(start_s_m, offset + span.offset);
      const end = Math.min(end_s_m, offset + span.end);
      if (end < start) continue;
      const [dx, dy] = span.direction;
      const middle = (start + end) / 2 - offset - span.offset;
      // Translation at constant heading extends the footprint by the planar span length.
      result.push(footprint({ position_m: span.start.map((value, axis) => value + middle * span.direction[axis]),
        yaw_rad: Math.atan2(dy, dx), length_m: shape.length_m + 2 * padding_m + (end - start) * Math.hypot(dx, dy),
        width_m: shape.width_m + 2 * padding_m }));
    }
  }
  return result;
}

export function hasSweptOverlap(first, second) {
  return first.some(a => second.some(b => footprintsOverlap(a, b)));
}

export function sweptConflictWindow(route, shape, other, { start_s_m = 0, end_s_m = route.length, padding_m = 0 } = {}) {
  let first = Infinity, last = -Infinity;
  function inspect(start, end) {
    if (!hasSweptOverlap(sweptPlanarFootprints(route, shape, { start_s_m: start, end_s_m: end, padding_m }), other)) return;
    if (end - start <= 0.125) {
      first = Math.min(first, start);
      last = Math.max(last, end);
      return;
    }
    const middle = (start + end) / 2;
    inspect(start, middle);
    inspect(middle, end);
  }
  inspect(start_s_m, end_s_m);
  return [first, last];
}
import { isVector, requireValid } from "./road-map.mjs";

const SWEEP_EPS = 1e-8;
const MAX_SUBDIVISIONS = 10;
const CLEAR = Object.freeze({ status: "clear" });
const INCONCLUSIVE = Object.freeze({ status: "inconclusive" });


/** Interpolate center, shortest yaw arc and measured dimensions between two poses. */
export function compilePlanarSweep(from, to) {
  for (const pose of [from, to]) {
    requireValid(isVector(pose?.position_m) && Number.isFinite(pose.yaw_rad) &&
      [pose.length_m, pose.width_m, pose.height_m ?? 1.5].every(value => Number.isFinite(value) && value > 0),
    "Invalid continuous footprint pose");
  }
  const initial = footprint(from);
  const final = footprint(to);
  const radius = Math.max(initial.radius, final.radius);
  const deltaYaw = to.yaw_rad % (2 * Math.PI) - from.yaw_rad % (2 * Math.PI);
  const yaw = Math.atan2(Math.sin(deltaYaw), Math.cos(deltaYaw));
  const halfLength = final.halfLength - initial.halfLength;
  const halfWidth = final.halfWidth - initial.halfWidth;
  const shapeRate = Math.hypot(halfLength, halfWidth) + radius * Math.abs(yaw);
  const [x, y, z] = from.position_m;
  const [endX, endY, endZ] = to.position_m;
  const top = z + (from.height_m ?? 1.5);
  const endTop = endZ + (to.height_m ?? 1.5);
  return { initial, startYaw: from.yaw_rad, vx: endX - x, vy: endY - y, yaw, halfLength, halfWidth, shapeRate,
    z, top, vz: endZ - z, vTop: endTop - top, minX: Math.min(x, endX) - radius, maxX: Math.max(x, endX) + radius,
    minY: Math.min(y, endY) - radius, maxY: Math.max(y, endY) + radius };
}

// Intersect the current time interval with start + rate * t > 0.
function clipPositive(window, start, rate) {
  if (rate === 0) return start > 0;
  const crossing = -start / rate;
  if (rate > 0) window[0] = Math.max(window[0], crossing);
  else window[1] = Math.min(window[1], crossing);
  return window[0] < window[1];
}

const axes = (a, b) => [[a.ux, a.uy], [-a.uy, a.ux], [b.ux, b.uy], [-b.uy, b.ux]];

function dimensionsAt(sweep, time) {
  const { initial, startYaw, yaw, halfLength, halfWidth } = sweep;
  const angle = startYaw + time * yaw;
  return { ux: Math.cos(angle), uy: Math.sin(angle), halfLength: initial.halfLength + time * halfLength,
    halfWidth: initial.halfWidth + time * halfWidth };
}

/** Test for positive overlap at a common time, including vertical separation. */
export function comparePlanarSweeps(a, b) {
  if (a.maxX <= b.minX || b.maxX <= a.minX || a.maxY <= b.minY || b.maxY <= a.minY) return CLEAR;
  const window = [0, 1];
  if (!clipPositive(window, a.top - b.z, a.vTop - b.vz) ||
      !clipPositive(window, b.top - a.z, b.vTop - a.vz)) return CLEAR;
  const dx = b.initial.x - a.initial.x, dy = b.initial.y - a.initial.y;
  const vx = b.vx - a.vx, vy = b.vy - a.vy;
  const changingShape = a.shapeRate + b.shapeRate;
  if (changingShape === 0) {
    // Fixed orientations reduce SAT to clipping four linear projection intervals.
    for (const [nx, ny] of axes(a.initial, b.initial)) {
      const limit = extent(a.initial, nx, ny) + extent(b.initial, nx, ny) - SWEEP_EPS;
      const separation = dx * nx + dy * ny, rate = vx * nx + vy * ny;
      if (!clipPositive(window, limit - separation, -rate) || !clipPositive(window, limit + separation, rate)) return CLEAR;
    }
    return { status: "overlap", fraction: (window[0] + window[1]) * 0.5 };
  }

  function check(start, end, depth) {
    const middle = (start + end) * 0.5;
    const first = dimensionsAt(a, middle), second = dimensionsAt(b, middle);
    let overlap = true;
    for (const [nx, ny] of axes(first, second)) {
      const separation = Math.abs((dx + vx * middle) * nx + (dy + vy * middle) * ny);
      const gap = separation - extent(first, nx, ny) - extent(second, nx, ny);
      const motion = (Math.abs(vx * nx + vy * ny) + changingShape) * (end - start) * 0.5;
      // This axis is kept fixed in world space while bounding motion over the interval.
      if (gap > motion + SWEEP_EPS) return CLEAR;
      if (gap >= -SWEEP_EPS) overlap = false;
    }
    if (overlap) return { status: "overlap", fraction: middle };
    if (depth === 0 || middle === start || middle === end) return INCONCLUSIVE;
    const left = check(start, middle, depth - 1);
    if (left.status === "overlap") return left;
    const right = check(middle, end, depth - 1);
    return right === CLEAR ? left : right;
  }

  return check(window[0], window[1], MAX_SUBDIVISIONS);
}
