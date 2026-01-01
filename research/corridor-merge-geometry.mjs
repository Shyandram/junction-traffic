// C-MZ1 MZ-1: merge-zone arbitration geometry (spec docs/superpowers/specs/2026-12-02-g27-1b-merge-zone-arbitration-design.md, section 4.3).
//
// Pure and engine-independent: a body is a compiled route (route-geometry compileRoutes) plus a shape { length_m, width_m, height_m? }, and a route position is the body's
// CENTRE on that route (the engine's agent.position; front = centre + length / 2). Two geometry sets per interval of centre positions [from, to]:
//  - swept (robust tier): the exact swept-span oriented boxes of planar-footprints `sweptPlanarFootprints`, one box per straight span the centre crosses. A box takes its
//    span's yaw and is NOT clipped at a polyline corner: poseAt takes the yaw of the span holding the centre, so a turning body whose centre is just before a corner
//    protrudes up to L/2 past it, and the detector sees that pose (review of rev 1, Important 4; ledger "C-MZ1 rev 2 reviewed"). The union of the boxes contains every
//    step-end pose with its centre in [from, to].
//  - pose-sampled (known-constraint tier, lines against a partner whose positions are known): the detector's own poses (snapshot -> footprint, through poseAt) at centres
//    every <= POSE_SAMPLE_M over [from, to], the interval ends included, and on both sides of every route corner (CORNER_EPS_M before it, the most protruding pose, and the
//    corner itself).
// Every element is a frozen planar body (planar-footprints `footprint` fields) with its height range [zLow, zHigh]; two elements touch by the C-CD1 test (corridor-world I-5):
// overlapping heights (z_a < z_b + h_b and z_b < z_a + h_a, abutting heights do not touch) and `footprintsOverlap`. Arithmetic is IEEE basic operations and the poseAt /
// footprint trigonometry, in a fixed iteration order (route parts, then spans, then increasing centre), so a C++ port can reproduce it.
//
// Sampling lemma (why pose samples every <= POSE_SAMPLE_M miss no touch the detector can see; review of MZ-1):
//  - one moving body against a fixed body: within one straight span the pose moves along its own axis as the centre moves, so the centres at which it touches the fixed
//    (convex) body form an interval at least L long (L plus the fixed body's projection on the axis, less the 1e-8 overlap margin), unless the interval is cut at a span
//    end. Every span end / corner is sampled on both sides (the corner and CORNER_EPS_M before it), so a sample spacing below L hits every touching interval; a cut
//    interval contains the sample on its side of the cut (up to CORNER_EPS_M).
//  - two moving bodies (both pose-sampled): the touching set of centre pairs is at least about W / sqrt(2) wide (the narrowest case is a diagonal crossing), so a grid of
//    spacing below W / 2 in each coordinate hits it.
//  - hence the precondition, asserted for every shape: sample_m < min(L, W) / 4 (a factor-of-2 margin on both bounds). For a car it is 0.445 m, for a motorcycle 0.175 m.
// Trigonometry: footprint() builds its unit vectors with cos / sin of the poseAt yaw (atan2 of the span direction) and its radius with Math.hypot; bodyAt goes through the
// same calls so that it is bit-identical to the detector's footprint. A C++ port must reproduce those calls (or both must change together); the arbitration itself runs in JS
// (spec 8), so C++ only needs this if the planner is ported.
//
// Restored poses: a body restored from an exact checkpoint keeps its lane-local s until it moves (corridor-world `restoredLocalS`, snapshot :2376-2379); bodyAt takes it as
// an option and draws that pose exactly as snapshot does. Pass it only for the body's step-start position (as corridor-world's bodiesOverlap does).
//
// Not covered (callers exclude these bodies, spec 2.2): lane-change poses, waiting-area poses and the emergency-lateral curve. A constant lateral offset (`offset_m`, the
// snapshot's plain left-normal shift) is supported for single poses and pose samples; for swept sets the caller pads by |offset| (`padding_m`), which is conservative.
import { footprint, footprintsOverlap, sweptPlanarFootprints } from "./planar-footprints.mjs";
import { poseAt, routePartAt } from "./route-geometry.mjs";

export const POSE_SAMPLE_M = 0.1; // spec 4.3: "sampled every <= 0.1 m"
export const CORNER_EPS_M = 1e-9; // the sample before a corner: centre still on the incoming span (poseAt uses `distance < end`), the protrusion within 1e-9 m of its supremum
const DEFAULT_HEIGHT_M = 1.5; // corridor-world: a profile without a height is 1.5 m tall (I-5, C-CD1)

function checkShape(shape) {
  const height = shape?.height_m ?? DEFAULT_HEIGHT_M;
  if (![shape?.length_m, shape?.width_m, height].every(value => Number.isFinite(value) && value > 0)) throw new TypeError("Invalid merge geometry shape");
  return height;
}

function checkInterval(from, to) {
  if (!(Number.isFinite(from) && Number.isFinite(to) && from <= to)) throw new RangeError(`Invalid merge geometry interval [${from}, ${to}]`);
}

/**
 * The detector's footprint of a body whose centre is at `center` on `route` (snapshot -> footprint), with its height range. `restoredLocalS`: the lane-local s of a restored
 * body that has not moved (snapshot: the pose on the segment of the route part holding `center`, at that local s).
 */
export function bodyAt(route, shape, center, { offset_m = 0, restoredLocalS } = {}) {
  const height = checkShape(shape);
  if (!Number.isFinite(center) || !Number.isFinite(offset_m)) throw new RangeError("Invalid merge geometry position");
  let pose;
  if (restoredLocalS === undefined) pose = poseAt(route, center, 0);
  else {
    const { segment } = routePartAt(route, center);
    if (!(Number.isFinite(restoredLocalS) && restoredLocalS >= 0 && restoredLocalS < segment.length)) throw new RangeError("Invalid merge geometry restored local s");
    pose = poseAt({ parts: [{ segment, offset: 0, end: segment.length }] }, restoredLocalS, 0);
  }
  let position = pose.position_m;
  if (offset_m !== 0) { // corridor-world snapshot: the left normal of the pose's yaw, times the offset
    const left = [-Math.sin(pose.yaw_rad), Math.cos(pose.yaw_rad), 0];
    position = position.map((component, axis) => component + left[axis] * offset_m);
  }
  const z = position[2];
  return Object.freeze({ ...footprint({ position_m: position, yaw_rad: pose.yaw_rad, length_m: shape.length_m, width_m: shape.width_m }),
    center, z, zLow: z, zHigh: z + height });
}

/**
 * The swept-span set of a body whose centre covers [from, to] (centre positions on `route`, clamped to the route by sweptPlanarFootprints): `sweptPlanarFootprints` boxes,
 * not clipped at corners, each with the height range of its span piece (lowest centre z to highest centre z plus the height).
 */
export function sweptBodies(route, shape, from, to, { padding_m = 0 } = {}) {
  const height = checkShape(shape);
  checkInterval(from, to);
  const boxes = sweptPlanarFootprints(route, shape, { start_s_m: from, end_s_m: to, padding_m });
  const heights = [];
  // the same part / span loop and clipping as sweptPlanarFootprints, so the i-th height range belongs to the i-th box
  for (const { offset, segment } of route.parts) {
    for (const span of segment.spans) {
      const start = Math.max(from, offset + span.offset), end = Math.min(to, offset + span.end);
      if (end < start) continue;
      const zAt = position => span.start[2] + (position - offset - span.offset) * span.direction[2];
      const first = zAt(start), last = zAt(end);
      heights.push([Math.min(first, last), Math.max(first, last) + height]);
    }
  }
  return Object.freeze(boxes.map((box, index) => Object.freeze({ ...box, zLow: heights[index][0], zHigh: heights[index][1] })));
}

/** The route corners (span starts after the first span of the route) with from < corner <= to, increasing. */
export function routeCorners(route, from, to) {
  const corners = [];
  for (const { offset, segment } of route.parts) {
    for (const span of segment.spans) {
      const corner = offset + span.offset;
      if (corner > 0 && corner > from && corner <= to && corner !== corners.at(-1)) corners.push(corner);
    }
  }
  return corners;
}

/**
 * The detector's poses of a body whose centre covers [from, to]: every <= POSE_SAMPLE_M, both ends, and both sides of every corner; increasing centres. `restoredLocalS`
 * (optional): `from` is a restored body's unmoved step-start position, drawn from its local s (bodyAt).
 */
export function poseSampledBodies(route, shape, from, to, { offset_m = 0, sample_m = POSE_SAMPLE_M, restoredLocalS } = {}) {
  checkShape(shape);
  checkInterval(from, to);
  if (!(sample_m > 0 && sample_m < Math.min(shape.length_m, shape.width_m) / 4)) {
    throw new RangeError(`Merge geometry sampling ${sample_m} m is not below min(L, W) / 4 for a ${shape.length_m} x ${shape.width_m} m body (sampling lemma)`);
  }
  const span = to - from;
  let count = Math.ceil(span / sample_m);
  if (count > 0 && span / count > sample_m) count++;
  const centers = [];
  for (let index = 0; index < count; index++) centers.push(from + span * index / count);
  centers.push(to);
  for (const corner of routeCorners(route, from, to)) {
    if (corner - CORNER_EPS_M > from) centers.push(corner - CORNER_EPS_M);
    centers.push(corner);
  }
  centers.sort((a, b) => a - b);
  const unique = centers.filter((center, index) => index === 0 || center !== centers[index - 1]);
  // `restoredLocalS`: the body is restored and has not moved; its step-start pose (the sample at `from`) is the restored one, as snapshot draws it
  return Object.freeze(unique.map((center, index) => bodyAt(route, shape, center, { offset_m, ...(index === 0 && { restoredLocalS }) })));
}

/** The C-CD1 touch test of two set elements: overlapping heights and a planar overlap. */
export function bodiesTouch(a, b) {
  return a.zLow < b.zHigh && b.zLow < a.zHigh && footprintsOverlap(a, b);
}

/** Whether any element of one set touches any element of the other. */
export function setsTouch(first, second) {
  for (const a of first) for (const b of second) if (bodiesTouch(a, b)) return true;
  return false;
}
