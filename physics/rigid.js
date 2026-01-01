// Planar rigid bodies with a height interval: continuous convex-outline contact and point impulses.
// Coordinates are ENU (x east, y north, z up), SI units. A body's position z is its base; the box
// occupies [z, z + height]. Bodies move with constant velocity and yaw rate inside one sweep.

import { nativeCore } from "./native-core.js";

const nativeImpulse = nativeCore?.solveContactImpulse;
if (nativeCore && typeof nativeImpulse !== "function") {
  throw new Error("JUNCTION_NATIVE_CORE must export solveContactImpulse");
}
export const contactBackend = nativeImpulse ? "cpp" : "javascript";
const nativeSweep = nativeCore?.sweepContact;
if (nativeCore && typeof nativeSweep !== "function") {
  throw new Error("JUNCTION_NATIVE_CORE must export sweepContact");
}
export const contactSweepBackend = nativeSweep ? "cpp" : "javascript";

const EPS = 1e-9;
const dot = (a, b) => a[0] * b[0] + a[1] * b[1];

// Pose of a body after `t` seconds of free motion (constant velocity and yaw rate).
export function advance(body, t) {
  if (t === 0) return body;
  const yaw = body.yaw + body.r * t;
  return { ...body, x: body.x + body.vx * t, y: body.y + body.vy * t, z: body.z + (body.vz ?? 0) * t, yaw };
}

// A body's shape is in its own frame (x forward, y left, origin at the body reference / centre of mass).
// Undamaged bodies are the length × width rectangle. Crushed bodies carry `body.pieces` (see structure.js):
// convex polygons, counter-clockwise, whose union is the crushed (possibly non-convex) outline, inside that
// rectangle. Contact between two bodies is the contact between their closest pieces.
export function rectangle(length, width) {
  const hx = length / 2, hy = width / 2;
  return [[hx, -hy], [hx, hy], [-hx, hy], [-hx, -hy]];
}

// One view per convex piece (same pose and velocity), or the body itself when it is one convex shape. Each view
// carries its seams: outward normals (body frame) of its edges that lie wholly against other pieces. A seam is
// inside the body, so it is never the direction to push another body out (see overlapConvex).
function parts(body) {
  const pieces = body.pieces;
  if (!pieces || pieces.length < 2 || body.convex) return null;
  const seams = seamNormals(pieces);
  return pieces.map((convex, index) => ({ ...body, convex, seams: seams[index] }));
}

const seamCache = new WeakMap();
export function seamNormals(pieces) {
  let cached = seamCache.get(pieces);
  if (cached) return cached;
  const edges = pieces.map(piece => piece.map((p, i) => [p, piece[(i + 1) % piece.length]]));
  cached = edges.map((own, index) => {
    const out = [];
    for (const [p, q] of own) {
      const length = Math.hypot(q[0] - p[0], q[1] - p[1]);
      if (length < 1e-9) continue;
      const u = [(q[0] - p[0]) / length, (q[1] - p[1]) / length];
      let covered = 0;
      edges.forEach((other, j) => {
        if (j === index) return;
        for (const [r, s] of other) {
          // Antiparallel and on the same line: the shared boundary between two pieces.
          const off = (point => Math.abs((point[0] - p[0]) * u[1] - (point[1] - p[1]) * u[0]));
          if (off(r) > 1e-7 || off(s) > 1e-7) continue;
          const tr = dot([r[0] - p[0], r[1] - p[1]], u), ts = dot([s[0] - p[0], s[1] - p[1]], u);
          if (ts >= tr) continue;
          covered += Math.max(0, Math.min(length, tr) - Math.max(0, ts));
        }
      });
      if (covered >= length - 1e-7) out.push([u[1], -u[0]]);
    }
    return out;
  });
  seamCache.set(pieces, cached);
  return cached;
}

// True when world direction `n` is the outward normal of one of the piece view's seams.
function onSeam(body, n) {
  if (!body.seams?.length) return false;
  const c = Math.cos(body.yaw), s = Math.sin(body.yaw);
  return body.seams.some(([lx, ly]) => (lx * c - ly * s) * n[0] + (lx * s + ly * c) * n[1] > 1 - 1e-9);
}

// Run `single(a, b)` over every pair of pieces and keep the best result by `better(candidate, best)`.
function overPieces(a, b, single, better) {
  const pa = parts(a), pb = parts(b);
  if (!pa && !pb) return single(a, b);
  let best;
  for (const x of pa ?? [a]) for (const y of pb ?? [b]) {
    const row = single(x, y);
    if (best === undefined || better(row, best)) best = row;
  }
  return best;
}

function frame(body) {
  const c = Math.cos(body.yaw);
  const s = Math.sin(body.yaw);
  const size = Math.hypot(body.length, body.width);
  const local = body.convex ?? body.pieces?.[0];
  if (!local) {
    // Undamaged: the rectangle, with its two axes directly (same vertices and order as rectangle()).
    const hx = body.length / 2, hy = body.width / 2, x = body.x, y = body.y;
    const ax = hx * c, ay = hx * s, bx = -hy * s, by = hy * c;
    return { c: [x, y], size, axes: [[c, s], [-s, c]],
      verts: [[x + ax - bx, y + ay - by], [x + ax + bx, y + ay + by], [x - ax + bx, y - ay + by], [x - ax - bx, y - ay - by]] };
  }
  const verts = local.map(([lx, ly]) => [body.x + lx * c - ly * s, body.y + lx * s + ly * c]);
  // Separating axes: outward edge normals, without antiparallel duplicates (a rectangle has two).
  const axes = [];
  for (let i = 0; i < verts.length; i++) {
    const a = verts[i], b = verts[(i + 1) % verts.length];
    const ex = b[0] - a[0], ey = b[1] - a[1];
    const length = Math.hypot(ex, ey);
    if (length < 1e-9) continue;
    const n = [ey / length, -ex / length];
    if (!axes.some(axis => Math.abs(dot(axis, n)) > 1 - 1e-12)) axes.push(n);
  }
  // Axis orientation (axisGap) needs a point inside the shape: the body reference for a whole outline, the
  // piece's centroid for one piece of a dented body (the reference can lie outside it).
  const centre = body.convex ? [verts.reduce((sum, v) => sum + v[0], 0) / verts.length, verts.reduce((sum, v) => sum + v[1], 0) / verts.length] : [body.x, body.y];
  return { c: centre, verts, axes, size };
}

function project(f, n) {
  let low = Infinity, high = -Infinity;
  for (const v of f.verts) {
    const p = dot(v, n);
    if (p < low) low = p;
    if (p > high) high = p;
  }
  return [low, high];
}

// Signed gap from a to b along axis (oriented a→b by the centre offset, as in the box version): negative = overlap.
function axisGap(fa, fb, axis) {
  const d = [fb.c[0] - fa.c[0], fb.c[1] - fa.c[1]];
  const n = dot(d, axis) < 0 ? [-axis[0], -axis[1]] : [axis[0], axis[1]];
  return { gap: project(fb, n)[0] - project(fa, n)[1], normal: n };
}

export function verticalOverlap(a, b) {
  return Math.min(a.z + a.height, b.z + b.height) - Math.max(a.z, b.z);
}

// Separating-axis test. Returns { depth, normal (a→b) } for the axis of least overlap, or null if separated.
// Bodies made of several pieces: the most deeply overlapping pair of pieces.
export function overlap(a, b) {
  if (verticalOverlap(a, b) <= 0) return null;
  return overPieces(a, b, overlapConvex, (row, best) => row && (!best || row.depth > best.depth));
}

function overlapConvex(a, b) {
  const fa = frame(a);
  const fb = frame(b);
  // Least overlap over the axes that are real faces: pushing b out through a's seam (or a through b's) would move
  // it into the neighbouring piece, so seam axes only count for separation.
  let best = null, any = null;
  for (const axis of [...fa.axes, ...fb.axes]) {
    const { gap: value, normal } = axisGap(fa, fb, axis);
    const depth = -value;
    if (depth <= 0) return null;
    if (!any || depth < any.depth - EPS) any = { depth, normal };
    if (onSeam(a, normal) || onSeam(b, [-normal[0], -normal[1]])) continue;
    if (!best || depth < best.depth - EPS) best = { depth, normal };
  }
  return best ?? any;
}

// Signed gap along the most separating axis (negative when overlapping); closest pair of pieces.
export function gap(a, b) {
  return overPieces(a, b, gapConvex, (row, best) => row.gap < best.gap);
}

function gapConvex(a, b) {
  const fa = frame(a);
  const fb = frame(b);
  let worst = { gap: -Infinity, normal: [1, 0] };
  for (const axis of [...fa.axes, ...fb.axes]) {
    const row = axisGap(fa, fb, axis);
    if (row.gap > worst.gap) worst = row;
  }
  return worst;
}

// Range of a body's outline along `tangent`, restricted to its support feature in direction `side * normal`:
// the vertices within `band` of the extreme. A face tilted by less than the band across its width counts as a
// face (a full-width hit 1° off still crushes the whole front, not one corner).
function supportSpan(f, normal, tangent, side, band = 0) {
  const dir = [normal[0] * side, normal[1] * side];
  const extreme = project(f, dir)[1];
  const tolerance = Math.max(1e-6 * f.size, band);
  let low = Infinity, high = -Infinity;
  for (const v of f.verts) {
    if (extreme - dot(v, dir) > tolerance) continue;
    const t = dot(v, tangent);
    if (t < low) low = t;
    if (t > high) high = t;
  }
  return [low, high];
}

// Contact point: middle of the overlapping support features, on the plane between the two bodies,
// at the middle of the shared height band. `band` (m) widens the support features (see supportSpan).
// Bodies made of several pieces: the closest pair of pieces.
export function contactPoint(a, b, normal, band = 0) {
  const pa = parts(a), pb = parts(b);
  if (!pa && !pb) return contactPointConvex(a, b, normal, band);
  let best = null, bestGap = Infinity;
  for (const x of pa ?? [a]) for (const y of pb ?? [b]) {
    const value = gapConvex(x, y).gap;
    if (value < bestGap) { bestGap = value; best = [x, y]; }
  }
  return contactPointConvex(best[0], best[1], normal, band);
}

function contactPointConvex(a, b, normal, band) {
  const fa = frame(a);
  const fb = frame(b);
  const tangent = [-normal[1], normal[0]];
  const plane = (project(fa, normal)[1] + project(fb, normal)[0]) / 2;
  const [aLow, aHigh] = supportSpan(fa, normal, tangent, 1, band);
  const [bLow, bHigh] = supportSpan(fb, normal, tangent, -1, band);
  let low = Math.max(aLow, bLow);
  let high = Math.min(aHigh, bHigh);
  const overlapping = low <= high;
  if (!overlapping) low = high = (low + high) / 2;
  const along = (low + high) / 2;
  const z = (Math.max(a.z, b.z) + Math.min(a.z + a.height, b.z + b.height)) / 2;
  const at = value => [plane * normal[0] + value * tangent[0], plane * normal[1] + value * tangent[1], z];
  return { point: at(along), width: Math.max(0, high - low), endpoints: overlapping ? [at(low), at(high)] : [] };
}

// True when the two support features along `normal` are moving apart everywhere on their spans.
function supportsSeparating(a, b, normal) {
  const fa = frame(a);
  const fb = frame(b);
  const tangent = [-normal[1], normal[0]];
  // Rotation is about the body reference (not the piece centroid).
  const speedAt = (body, f, along) => body.vx * normal[0] + body.vy * normal[1] - body.r * (along - dot([body.x, body.y], tangent));
  const first = supportSpan(fa, normal, tangent, 1);
  const second = supportSpan(fb, normal, tangent, -1);
  return Math.min(...second.map(along => speedAt(b, fb, along))) - Math.max(...first.map(along => speedAt(a, fa, along))) > 1e-9;
}

function separatingAxes(a, b) {
  const fa = frame(a);
  const fb = frame(b);
  return [...fa.axes, ...fb.axes].map(axis => axisGap(fa, fb, axis));
}

// Normal velocity of b relative to a at a world point (negative = closing).
export function normalSpeedAt(a, b, point, normal) {
  const va = pointVelocity(a, point);
  const vb = pointVelocity(b, point);
  return (vb[0] - va[0]) * normal[0] + (vb[1] - va[1]) * normal[1];
}

export function pointVelocity(body, point) {
  const rx = point[0] - body.x;
  const ry = point[1] - body.y;
  return [body.vx - body.r * ry, body.vy + body.r * rx];
}

// Support band for an impact: a structure crushes roughly 0.03 m per m/s of closing speed (NCAP: ~0.45 m at
// 15.6 m/s), so support vertices that close within that depth share the impact.
const CRUSH_BAND_S = 0.03;
const MAX_BAND_M = 0.6;

// Earliest time of impact within [0, horizon]. Conservative advancement on the separating gap with a
// bound on rotational motion, then bisection to a small penetration tolerance. Bodies made of several pieces:
// the earliest impact over all pairs of pieces.
export function sweep(a, b, horizon, tolerance = 1e-6) {
  if ((a.vz ?? 0) === (b.vz ?? 0) && verticalOverlap(a, b) <= 0) return null;
  const pa = parts(a), pb = parts(b);
  if (!pa && !pb) return sweepConvex(a, b, horizon, tolerance);
  const hits = [];
  for (const x of pa ?? [a]) for (const y of pb ?? [b]) {
    const hit = sweepConvex(x, y, horizon, tolerance);
    if (hit) hits.push(hit);
  }
  if (!hits.length) return null;
  // Where a dent's floor meets its side walls, several pieces touch within microseconds: of the hits that are
  // simultaneous with the first, keep the one closing fastest (the floor, not the wall grazed at its edge).
  const first = Math.min(...hits.map(hit => hit.time));
  let best = null, bestClosing = -Infinity;
  const simultaneous = hits.filter(hit => hit.time <= first + PIECE_SIMULTANEOUS_S);
  for (const hit of simultaneous) {
    const closing = -normalSpeedAt(advance(a, hit.time), advance(b, hit.time), hit.point, hit.normal);
    if (closing > bestClosing) { bestClosing = closing; best = hit; }
  }
  // Pieces meeting the same plane within the crush band (a wall meeting both shoulders of a notch, or a face
  // stepped by an earlier shallow dent) are one contact spanning all of them, as the band does for the vertices
  // of one convex shape: a full-width hit stays full-width and a symmetric one gives no torque.
  const tangent = [-best.normal[1], best.normal[0]];
  const along = dot(best.point, tangent);
  const window = Math.max(PIECE_SIMULTANEOUS_S, Math.min(MAX_BAND_M, CRUSH_BAND_S * bestClosing) / Math.max(bestClosing, EPS));
  let low = Infinity, high = -Infinity;
  for (const hit of hits) {
    if (hit.time > first + window || dot(hit.normal, best.normal) < 1 - 1e-6) continue;
    const centre = dot(hit.point, tangent);
    low = Math.min(low, centre - hit.width / 2);
    high = Math.max(high, centre + hit.width / 2);
  }
  const shift = (low + high) / 2 - along;
  if (Math.abs(shift) < 1e-12 && Math.abs(high - low - best.width) < 1e-12) return best;
  return { ...best, point: [best.point[0] + shift * tangent[0], best.point[1] + shift * tangent[1], best.point[2]], width: high - low };
}
const PIECE_SIMULTANEOUS_S = 1e-4;

function sweepConvex(a, b, horizon, tolerance) {
  if (!nativeSweep) return sweepConvexReference(a, b, horizon, tolerance);
  const result = new Float64Array(8);
  if (!nativeSweep(packSweepBody(a), packSweepBody(b), horizon, tolerance, result)) return null;
  const [time, nx, ny, x, y, z, width, depth] = result;
  return { time, normal: [nx, ny], point: [x, y, z], width, depth };
}

function packSweepBody(body) {
  const outline = body.convex ?? body.pieces?.[0];
  const packed = new Float64Array(12 + (outline?.length ?? 0) * 2);
  packed.set([body.x, body.y, body.z, body.yaw, body.vx, body.vy, body.vz ?? 0, body.r,
    body.length, body.width, body.height, body.convex ? 1 : 0]);
  if (outline) for (const [index, vertex] of outline.entries()) packed.set(vertex, 12 + index * 2);
  return packed;
}

function sweepConvexReference(a, b, horizon, tolerance) {
  const radiusA = Math.hypot(a.length, a.width) / 2;
  const radiusB = Math.hypot(b.length, b.width) / 2;
  const relative = Math.hypot(b.vx - a.vx, b.vy - a.vy);
  const bound = relative + Math.abs(a.r) * radiusA + Math.abs(b.r) * radiusB;
  let t = 0;
  for (let iteration = 0; iteration < 200; iteration++) {
    const pa = advance(a, t);
    const pb = advance(b, t);
    if (verticalOverlap(pa, pb) <= 0) {
      if ((a.vz ?? 0) === (b.vz ?? 0)) return null;
      t += 0.01;
      if (t > horizon) return null;
      continue;
    }
    const g = gapConvex(pa, pb);
    if (g.gap <= tolerance) {
      // Touching or (at t = 0) already overlapping: same closing/opening rule as the core sweep.
      const closing = Math.max(0, -((b.vx - a.vx) * g.normal[0] + (b.vy - a.vy) * g.normal[1]));
      const contact = contactPointConvex(pa, pb, g.normal, Math.min(MAX_BAND_M, CRUSH_BAND_S * closing));
      const { width } = contact;
      // Closing at the middle or an end of the contact span, and no near-contact axis already opening.
      const point = [contact.point, ...contact.endpoints].find(candidate => normalSpeedAt(pa, pb, candidate, g.normal) < -EPS);
      const opening = (a.r || b.r) && separatingAxes(pa, pb).some(axis => axis.gap >= -1e-4 && supportsSeparating(pa, pb, axis.normal));
      if (!point || opening) {
        // Touching but not closing (grazing): step a little and keep looking.
        t += Math.max(tolerance * 4, 1e-4) / Math.max(bound, 1e-3);
        if (t > horizon) return null;
        continue;
      }
      return { time: t, normal: g.normal, point, width, depth: Math.max(0, -g.gap) };
    }
    if (bound <= EPS) return null;
    const step = g.gap / bound;
    t += step;
    if (t > horizon) return null;
  }
  return null;
}

// Point impulse between two planar bodies with restitution and Coulomb friction.
// Bodies need: vx, vy, r, invMass, invInertia, x, y. Returns impulses and the energy dissipated.
export function impulse(a, b, point, normal, { restitution = 0.2, friction = 0 } = {}) {
  if (nativeImpulse) {
    const result = nativeImpulse(a.x, a.y, a.vx, a.vy, a.r, a.invMass, a.invInertia,
      b.x, b.y, b.vx, b.vy, b.r, b.invMass, b.invInertia, point[0], point[1], normal[0], normal[1], restitution, friction);
    const { applied, jn, jt, closing, dissipated } = result;
    if (applied) {
      if (a.invMass || a.invInertia) {
        a.vx = result.avx;
        a.vy = result.avy;
        a.r = result.ar;
      }
      if (b.invMass || b.invInertia) {
        b.vx = result.bvx;
        b.vy = result.bvy;
        b.r = result.br;
      }
    }
    return { jn, jt, closing, dissipated };
  }
  const [nx, ny] = normal;
  const tx = -ny;
  const ty = nx;
  const ra = [point[0] - a.x, point[1] - a.y];
  const rb = [point[0] - b.x, point[1] - b.y];
  const crossA = (r, x, y) => r[0] * y - r[1] * x;
  const raN = crossA(ra, nx, ny);
  const rbN = crossA(rb, nx, ny);
  const raT = crossA(ra, tx, ty);
  const rbT = crossA(rb, tx, ty);
  const va = pointVelocity(a, point);
  const vb = pointVelocity(b, point);
  const vn = (vb[0] - va[0]) * nx + (vb[1] - va[1]) * ny;
  const vt = (vb[0] - va[0]) * tx + (vb[1] - va[1]) * ty;
  const mN = a.invMass + b.invMass + a.invInertia * raN * raN + b.invInertia * rbN * rbN;
  const before = kinetic(a) + kinetic(b);
  if (vn >= 0 || mN <= 0) return { jn: 0, jt: 0, closing: Math.max(0, -vn), dissipated: 0 };
  let jn = -(1 + restitution) * vn / mN;
  let jt = 0;
  if (friction > 0) {
    const mT = a.invMass + b.invMass + a.invInertia * raT * raT + b.invInertia * rbT * rbT;
    // Tangential slip after the normal impulse (coupling through rotation), stopped up to the friction cone.
    const coupling = a.invInertia * raN * raT + b.invInertia * rbN * rbT;
    const slip = vt + coupling * jn;
    if (mT > 0) jt = Math.max(-friction * jn, Math.min(friction * jn, -slip / mT));
  }
  const px = jn * nx + jt * tx;
  const py = jn * ny + jt * ty;
  apply(a, -px, -py, ra);
  apply(b, px, py, rb);
  const after = kinetic(a) + kinetic(b);
  return { jn, jt, closing: -vn, dissipated: Math.max(0, before - after) };
}

function apply(body, px, py, r) {
  if (!body.invMass && !body.invInertia) return;
  body.vx += px * body.invMass;
  body.vy += py * body.invMass;
  body.r += (r[0] * py - r[1] * px) * body.invInertia;
}

export function kinetic(body) {
  if (!body.invMass) return 0;
  const m = 1 / body.invMass;
  const inertia = body.invInertia ? 1 / body.invInertia : 0;
  return 0.5 * m * (body.vx * body.vx + body.vy * body.vy) + 0.5 * inertia * body.r * body.r;
}

// Collision kind from the first body's heading, the relative heading and the normal.
export function contactKind(a, b, normal) {
  if (a.loose || b.loose || !a.invMass || !b.invMass) return a.type === "pedestrian" || b.type === "pedestrian" ? "pedestrian" : "object";
  if (a.type === "pedestrian" || b.type === "pedestrian") return "pedestrian";
  const alignment = Math.cos(a.yaw - b.yaw);
  const along = Math.abs(normal[0] * Math.cos(a.yaw) + normal[1] * Math.sin(a.yaw));
  if (along > 0.8 && alignment > 0.8) return "rear_end";
  if (along > 0.8 && alignment < -0.8) return "head_on";
  return "side";
}
