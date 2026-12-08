// Local structure: permanent crush stored per station along each face, so an offset impact crushes only the
// struck part of the bumper. The crushed body (dents kept, as convex pieces for contact) is what later contacts
// hit and what body_bounds_m reports, in the same solver frame.
//
// Each face has stations at a fixed spacing. A contact deposits its crush energy uniformly over its contact span
// (energy per unit width, J/m) and every station in that span accumulates it. A station's crush follows the
// Campbell line for its zone, C = (sqrt(2·B·e) − A) / B with e the accumulated energy per unit width, clamped to
// the zone's maximum. For one contact this is exactly the zone crush damage.js reports; for several contacts at
// different places on one face, each place keeps its own crush (damage.js keeps one combined value per zone).
//
// The body frame is the vehicle's: x forward, y left, origin at the reference point (centre of the footprint,
// which is also the centre of mass here). Mass and inertia do not change with crush.

import { STIFFNESS } from "./damage.js";
import { physicsType } from "./vehicle.js";
import { nativeCore } from "./native-core.js";

const STATION_SPACING_M = 0.2;
const EDGE_M = 0.05; // width of a dent's side wall
const MERGE_M = 0.02; // a contact edge this close to a station reuses it
const MAX_STATIONS = 160; // per face; beyond this a dent edge falls back to the nearest station
const FACES = ["front", "rear", "left", "right"];
const nativeDepositCrush = nativeCore?.depositStructuralCrush;
const nativeCrushedOutline = nativeCore?.reconstructCrushedOutline;
if (nativeCore && typeof nativeDepositCrush !== "function") throw new Error("Junction core lacks depositStructuralCrush");
if (nativeCore && typeof nativeCrushedOutline !== "function") throw new Error("Junction core lacks reconstructCrushedOutline");
export const structuralCrushBackend = nativeDepositCrush ? "native" : "javascript";
const PACKET_HEADER = 2, STATION_STRIDE = 3, EXTRA_STATIONS = 4;
let crushPacket;
let outlineProfiles;

// Station coordinates: across the width (y) for front/rear, along the length (x) for left/right.
const stationCount = extent => Math.max(3, Math.ceil(extent / STATION_SPACING_M) + 1);
const stationCoordinate = (extent, i, count) => -extent / 2 + extent * i / (count - 1);

function stations(extent) {
  const count = stationCount(extent);
  return Array.from({ length: count }, (_, i) => stationCoordinate(extent, i, count));
}

// A deposit can change local energy while leaving the outline and its version unchanged.
export function isPristineStructure(structure) {
  if (structure.version !== 0) return false;
  for (const zone of FACES) {
    const extent = zone === "front" || zone === "rear" ? structure.width : structure.length;
    const count = stationCount(extent);
    const { coords, energy, crush } = structure.faces[zone];
    if (coords.length !== count) return false;
    for (let i = 0; i < count; i++) {
      if (energy[i] !== 0 || crush[i] !== 0 || coords[i] !== stationCoordinate(extent, i, count)) return false;
    }
  }
  return true;
}

export function createStructure(body) {
  const across = stations(body.width), along = stations(body.length);
  // Each face owns its station list (stations are inserted per face at dent edges).
  const face = coords => ({ coords: [...coords], energy: coords.map(() => 0), crush: coords.map(() => 0) });
  return { length: body.length, width: body.width, height: body.height, type: body.type,
    faces: { front: face(across), rear: face(across), left: face(along), right: face(along) }, version: 0 };
}

function coefficients(type, zone) {
  return (STIFFNESS[physicsType(type)] ?? STIFFNESS.car)[zone];
}

// Deposit `energy` (J) on `zone` over a contact of width `width` centred at body-frame point (lx, ly). Returns
// the face's largest crush increase (m), so callers can tell whether the shape changed.
export function depositCrush(structure, zone, lx, ly, width, energy) {
  if (!(energy > 0)) return 0;
  const face = structure.faces[zone];
  const [A, B, max] = coefficients(structure.type, zone);
  const centre = zone === "front" || zone === "rear" ? ly : lx;
  // Energy per unit width uses the same clamped width as damage.js (so one contact gives the same crush depth);
  // the stations covered are those under the actual contact span, so a full-width contact (span = body width,
  // wider than the 1.8 m clamp) still reaches the end stations at the corners.
  const span = Math.max(0.3, Math.min(width || 0.6, 1.8));
  const density = energy / span;
  const reach = Math.max(span, width || 0) / 2;
  const grew = nativeDepositCrush && Number.isFinite(centre)
    ? depositNative(face, centre, reach, density, A, B, max)
    : depositStations(face, centre, reach, density, A, B, max);
  if (grew > 0) structure.version += 1;
  return grew;
}

function depositNative(face, centre, reach, density, A, B, max) {
  const { coords, energy, crush } = face;
  const capacity = PACKET_HEADER + (Math.max(MAX_STATIONS, coords.length) + EXTRA_STATIONS) * STATION_STRIDE;
  if (!crushPacket || crushPacket.length < capacity) crushPacket = new Float64Array(capacity);
  crushPacket[0] = coords.length;
  for (let i = 0; i < coords.length; i += 1) {
    const start = PACKET_HEADER + i * STATION_STRIDE;
    crushPacket[start] = coords[i];
    crushPacket[start + 1] = energy[i];
    crushPacket[start + 2] = crush[i];
  }
  nativeDepositCrush(crushPacket, centre, reach, density, A, B, max);
  coords.length = energy.length = crush.length = crushPacket[0];
  for (let i = 0; i < coords.length; i += 1) {
    const start = PACKET_HEADER + i * STATION_STRIDE;
    coords[i] = crushPacket[start];
    energy[i] = crushPacket[start + 1];
    crush[i] = crushPacket[start + 2];
  }
  return crushPacket[1];
}

function depositStations(face, centre, reach, density, A, B, max) {
  // Stations at the contact's edges (and EDGE_M outside them, holding the crush already there), so the dent is
  // flat across the contact with steep walls instead of a ramp over the 0.2 m station spacing.
  for (const s of [centre - reach - EDGE_M, centre - reach, centre + reach, centre + reach + EDGE_M]) insertStation(face, s);
  // An edge that snapped to an existing station (within MERGE_M) still crushes it.
  let touched = face.coords.map((s, i) => Math.abs(s - centre) <= reach + MERGE_M ? i : -1).filter(i => i >= 0);
  if (!touched.length) {
    // Narrower than the station spacing: the nearest station takes it.
    let nearest = 0;
    face.coords.forEach((s, i) => { if (Math.abs(s - centre) < Math.abs(face.coords[nearest] - centre)) nearest = i; });
    touched = [nearest];
  }
  let grew = 0;
  for (const i of touched) {
    face.energy[i] += density;
    const crush = Math.min(max, Math.max(face.crush[i], Math.max(0, (Math.sqrt(2 * B * face.energy[i]) - A) / B)));
    grew = Math.max(grew, crush - face.crush[i]);
    face.crush[i] = crush;
  }
  return grew;
}

// Index i with coords[i] <= s < coords[i + 1] (coords sorted, s inside the face).
function segment(coords, s) {
  let low = 0, high = coords.length - 2;
  while (low < high) {
    const mid = (low + high + 1) >> 1;
    if (coords[mid] <= s) low = mid; else high = mid - 1;
  }
  return low;
}

// Crush of a face at coordinate s (linear between stations).
function crushAt(face, s) {
  const { coords, crush } = face;
  if (s <= coords[0]) return crush[0];
  if (s >= coords[coords.length - 1]) return crush[crush.length - 1];
  const i = segment(coords, s);
  const t = (s - coords[i]) / (coords[i + 1] - coords[i]);
  return crush[i] + (crush[i + 1] - crush[i]) * t;
}

// Add a station at s (inside the face, not within MERGE_M of an existing one) with the energy and crush
// interpolated from its neighbours, so the existing profile is unchanged.
function insertStation(face, s) {
  const { coords } = face;
  if (s <= coords[0] + MERGE_M || s >= coords[coords.length - 1] - MERGE_M || coords.length >= MAX_STATIONS) return;
  const i = segment(coords, s);
  if (s - coords[i] < MERGE_M || coords[i + 1] - s < MERGE_M) return;
  const t = (s - coords[i]) / (coords[i + 1] - coords[i]);
  coords.splice(i + 1, 0, s);
  face.energy.splice(i + 1, 0, face.energy[i] + (face.energy[i + 1] - face.energy[i]) * t);
  face.crush.splice(i + 1, 0, face.crush[i] + (face.crush[i + 1] - face.crush[i]) * t);
}

export function maxCrush(structure) {
  return Object.fromEntries(FACES.map(zone => [zone, Math.max(...structure.faces[zone].crush)]));
}

const cross = (o, a, b) => (a[0] - o[0]) * (b[1] - o[1]) - (a[1] - o[1]) * (b[0] - o[0]);
const area = polygon => polygon.reduce((sum, p, i) => sum + cross([0, 0], p, polygon[(i + 1) % polygon.length]), 0) / 2;
const MAX_PIECES = 16;
const EXACT_M = 1e-7; // a merge within 0.1 µm of the exact union counts as exact
const MERGE_DEPTH_M = 0.02; // deepest material a merge may add when there are more than MAX_PIECES pieces
const snap = value => Math.round(value * 1e9) / 1e9;

// Crushed shape as convex pieces (counter-clockwise polygons in the body frame) whose union is exactly the
// crushed body, or null when nothing is crushed (callers then use the plain rectangle, so undamaged bodies keep
// exactly the original geometry). The body is the set of points behind every face's crushed profile:
//   rear(y) ≤ x ≤ front(y)  and  right(x) ≤ y ≤ left(x),
// each profile piecewise linear between that face's stations. Cutting the width into slabs at every front/rear
// station, at y = 0 and at the levels of the side stations' crush makes every boundary straight inside a slab,
// so each slab is a few trapezoids clipped by two straight lines: convex, and together exact by construction
// (dents on two faces that meet at a corner need no special case). Both side faces are applied in every slab, so
// a side crush past the centreline (narrow bodies) still removes material. Slabs are then merged upward while the
// union stays convex. Above MAX_PIECES pieces, merging also accepts unions whose added material is at most
// MERGE_DEPTH_M deep at any point (shallow steps go, any real dent stays), keeping the result with the fewest
// pieces. Side dents that split a slab into separate columns cannot merge, so the count can still exceed
// MAX_PIECES on heavily dented sides; the shape stays exact to MERGE_DEPTH_M rather than being simplified.
// A body crushed to nothing (opposite faces met) keeps a 1 cm residual so it is never read as undamaged.
export function crushedOutline(structure) {
  const { faces } = structure;
  if (FACES.every(zone => faces[zone].crush.every(value => value === 0))) return null;
  if (nativeCrushedOutline && Number.isFinite(structure.length) && Number.isFinite(structure.width)) {
    return reconstructNative(structure);
  }
  const hx = structure.length / 2, hy = structure.width / 2;
  const front = y => hx - crushAt(faces.front, y), rear = y => -hx + crushAt(faces.rear, y);
  const levels = [-hy, 0, hy, ...faces.front.coords, ...faces.rear.coords];
  faces.left.crush.forEach(c => { if (c > 0) levels.push(hy - c); });
  faces.right.crush.forEach(c => { if (c > 0) levels.push(-(hy - c)); });
  // Coordinates are snapped to a 1 nm grid so that equal levels and vertices from different faces compare equal
  // (0.74 against 0.7400000000000002 would otherwise leave sliver slabs and mis-ordered hull points).
  const ys = [...new Set(levels.filter(y => y >= -hy && y <= hy).map(snap))].sort((a, b) => a - b);
  // A side face allows y where its crush is at most hy − y (left) or hy + y (right).
  const sides = [[faces.left, y => hy - y], [faces.right, y => hy + y]];
  const crushed = Object.fromEntries(FACES.map(zone => [zone, faces[zone].crush.some(value => value > 0)]));
  const slabs = [];
  for (let i = 0; i < ys.length - 1; i++) {
    const ya = ys[i], yb = ys[i + 1];
    if (yb - ya < 1e-9) continue;
    const ym = (ya + yb) / 2;
    const along = (a, b) => p => a + (b - a) * (p[1] - ya) / (yb - ya);
    // Each side face's free x-intervals in this slab, as pairs of edge lines x(y).
    // (An end at the face's own end, x = ±hx, is the rectangle edge: no clip needed.)
    const [leftRows, rightRows] = sides.map(([face, level]) => freeIntervals(face, level(ym)).map(([start, end]) => {
      const at = (endpoint, y) => endpoint.k === undefined ? endpoint.x : crossing(face, endpoint.k, level(y));
      const keeps = [];
      if (start.k !== undefined || start.x > -hx) { const line = along(at(start, ya), at(start, yb)); keeps.push(p => p[0] - line(p)); }
      if (end.k !== undefined || end.x < hx) { const line = along(at(end, ya), at(end, yb)); keeps.push(p => line(p) - p[0]); }
      return keeps;
    }));
    const ends = [];
    if (crushed.front) { const line = along(front(ya), front(yb)); ends.push(p => line(p) - p[0]); }
    if (crushed.rear) { const line = along(rear(ya), rear(yb)); ends.push(p => p[0] - line(p)); }
    const rows = [];
    for (const leftKeeps of leftRows) for (const rightKeeps of rightRows) {
      let polygon = [[-hx, ya], [hx, ya], [hx, yb], [-hx, yb]];
      for (const keep of [...leftKeeps, ...rightKeeps, ...ends]) polygon = clip(polygon, keep);
      polygon = dedupe(polygon.map(([x, y]) => [snap(x), snap(y)]));
      if (polygon.length >= 3 && area(polygon) > 1e-9) rows.push(polygon);
    }
    rows.sort((p, q) => Math.min(...p.map(v => v[0])) - Math.min(...q.map(v => v[0])));
    slabs.push({ ya, yb, rows });
  }
  let pieces = mergeSlabs(slabs, EXACT_M);
  for (const depth of [MERGE_DEPTH_M / 4, MERGE_DEPTH_M / 2, MERGE_DEPTH_M]) {
    if (pieces.length <= MAX_PIECES) break;
    const coarser = mergeSlabs(slabs, depth);
    if (coarser.length < pieces.length) pieces = coarser;
  }
  if (!pieces.length) {
    // Opposite faces met: a 1 cm square residual where the body collapsed.
    const x = Math.max(-hx, Math.min(hx, (front(0) + rear(0)) / 2)), r = 0.005;
    pieces = [[[x - r, -r], [x + r, -r], [x + r, r], [x - r, r]]];
  }
  return { pieces };
}

export function packCrushProfiles({ faces }) {
  const size = FACES.reduce((total, zone) => total + 2 * faces[zone].coords.length, FACES.length);
  if (!outlineProfiles || outlineProfiles.length < size) outlineProfiles = new Float64Array(size);
  let index = FACES.length;
  FACES.forEach((zone, face) => {
    const { coords, crush } = faces[zone];
    outlineProfiles[face] = coords.length;
    for (let i = 0; i < coords.length; i += 1) {
      outlineProfiles[index++] = coords[i];
      outlineProfiles[index++] = crush[i];
    }
  });
  return outlineProfiles.subarray(0, size);
}

function reconstructNative(structure) {
  const packed = nativeCrushedOutline(packCrushProfiles(structure), structure.length, structure.width);
  let index = 1;
  const pieces = Array.from({ length: packed[0] }, () => {
    const points = packed[index++];
    return Array.from({ length: points }, () => [packed[index++], packed[index++]]);
  });
  return pieces.length ? { pieces } : null;
}

// x-intervals of a side face where its crush is at most `level` (the body reaches that far sideways), each end
// either a fixed x or the crossing on segment k (which moves with the level inside a slab).
function freeIntervals(face, level) {
  const { coords, crush } = face;
  const out = [];
  let open = crush[0] <= level ? { x: coords[0] } : null;
  for (let k = 0; k < coords.length - 1; k++) {
    const ok0 = crush[k] <= level, ok1 = crush[k + 1] <= level;
    if (ok0 && !ok1) { out.push([open, { k }]); open = null; }
    else if (!ok0 && ok1) open = { k };
  }
  if (open) out.push([open, { x: coords[coords.length - 1] }]);
  return out;
}

function crossing(face, k, level) {
  const x0 = face.coords[k], x1 = face.coords[k + 1], c0 = face.crush[k], c1 = face.crush[k + 1];
  return x0 + (level - c0) / (c1 - c0) * (x1 - x0);
}

// Sutherland–Hodgman clip of a convex polygon to the side where the linear function `keep` is ≥ 0.
function clip(polygon, keep) {
  const out = [];
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length];
    const fp = keep(p), fq = keep(q);
    if (fp >= 0) out.push(p);
    if ((fp >= 0) !== (fq >= 0)) {
      const t = fp / (fp - fq);
      out.push([p[0] + (q[0] - p[0]) * t, p[1] + (q[1] - p[1]) * t]);
    }
  }
  return out;
}

function dedupe(polygon) {
  // 0.1 µm: two crossings of one level on adjacent segments can land a few snap steps apart; a sub-µm edge
  // between them has an arbitrary direction and would make the piece slightly non-convex.
  return polygon.filter((p, i) => { const q = polygon[(i + 1) % polygon.length]; return Math.abs(p[0] - q[0]) > 1e-7 || Math.abs(p[1] - q[1]) > 1e-7; });
}

// Andrew's monotone chain; collinear points removed. Counter-clockwise.
function convexHull(points) {
  const sorted = [...points].sort((p, q) => p[0] - q[0] || p[1] - q[1]);
  const lower = [], upper = [];
  for (const p of sorted) {
    while (lower.length >= 2 && cross(lower[lower.length - 2], lower[lower.length - 1], p) <= 1e-12) lower.pop();
    lower.push(p);
  }
  for (let i = sorted.length - 1; i >= 0; i--) {
    const p = sorted[i];
    while (upper.length >= 2 && cross(upper[upper.length - 2], upper[upper.length - 1], p) <= 1e-12) upper.pop();
    upper.push(p);
  }
  upper.pop(); lower.pop();
  return lower.concat(upper);
}

// Extent [min x, max x] of a polygon's vertices at height y (its edge on that slab boundary), or null.
function edgeAt(polygon, y) {
  const xs = polygon.filter(p => Math.abs(p[1] - y) < 1e-9).map(p => p[0]);
  return xs.length >= 2 ? [Math.min(...xs), Math.max(...xs)] : null;
}

// x-extent [min, max] of a convex polygon's section at height y, or null.
function sectionAt(polygon, y) {
  let lo = Infinity, hi = -Infinity;
  for (let i = 0; i < polygon.length; i++) {
    const p = polygon[i], q = polygon[(i + 1) % polygon.length];
    if (y < Math.min(p[1], q[1]) - 1e-12 || y > Math.max(p[1], q[1]) + 1e-12) continue;
    const xs = Math.abs(q[1] - p[1]) < 1e-12 ? [p[0], q[0]] : [p[0] + (q[0] - p[0]) * (y - p[1]) / (q[1] - p[1])];
    for (const x of xs) { lo = Math.min(lo, x); hi = Math.max(hi, x); }
  }
  return lo <= hi ? [lo, hi] : null;
}

// Deepest material (m, measured along x) that `hull` adds to the union of `parts` — slab polygons stacked in y,
// one per height except on shared edges. Both boundaries are straight between the vertex heights, so the
// largest gap is at one of them.
function addedDepth(hull, parts) {
  let worst = 0;
  for (const y of new Set([...hull, ...parts.flat()].map(p => p[1]))) {
    const h = sectionAt(hull, y);
    let lo = Infinity, hi = -Infinity;
    for (const part of parts) { const s = sectionAt(part, y); if (s) { lo = Math.min(lo, s[0]); hi = Math.max(hi, s[1]); } }
    if (h && lo <= hi) worst = Math.max(worst, lo - h[0], h[1] - hi);
  }
  return worst;
}

// Merge each piece with the one below it when they share their whole slab-boundary edge and the union is convex
// (its hull adds material at most `depth` m deep anywhere, against all the slab polygons merged so far).
function mergeSlabs(slabs, depth) {
  const done = [];
  let open = []; // pieces whose top edge is the previous slab's yb: { polygon, parts, top }
  for (const { ya, yb, rows } of slabs) {
    const next = [];
    const used = new Set();
    for (const polygon of rows) {
      const bottom = edgeAt(polygon, ya);
      let merged = null;
      if (bottom) {
        for (const [index, piece] of open.entries()) {
          if (used.has(index) || !piece.top || Math.abs(piece.top[0] - bottom[0]) > 1e-9 || Math.abs(piece.top[1] - bottom[1]) > 1e-9) continue;
          const hull = convexHull([...piece.polygon, ...polygon]);
          const parts = [...piece.parts, polygon];
          // Added area is at most depth × height, so it settles most cases without measuring the depth.
          const added = area(hull) - piece.area - area(polygon);
          const ys = hull.map(p => p[1]);
          if (added > depth * (Math.max(...ys) - Math.min(...ys)) + 1e-12) continue;
          if (added <= 1e-12 || addedDepth(hull, parts) <= depth) { merged = { polygon: hull, parts, area: piece.area + area(polygon) }; used.add(index); break; }
        }
      }
      const piece = merged ?? { polygon, parts: [polygon], area: area(polygon) };
      piece.top = edgeAt(piece.polygon, yb);
      next.push(piece);
    }
    open.forEach((piece, index) => { if (!used.has(index)) done.push(piece.polygon); });
    open = next;
  }
  return [...done, ...open.map(piece => piece.polygon)];
}

// body_bounds_m: the crushed body's extent in the body frame (front, left, up), base at z = 0.
export function bodyBounds(structure, pieces) {
  const round = value => Math.round(value * 1000) / 1000;
  if (!pieces?.length) {
    return { min: [round(-structure.length / 2), round(-structure.width / 2), 0], max: [round(structure.length / 2), round(structure.width / 2), round(structure.height)] };
  }
  const points = pieces.flat();
  const xs = points.map(p => p[0]), ys = points.map(p => p[1]);
  return { min: [round(Math.min(...xs)), round(Math.min(...ys)), 0], max: [round(Math.max(...xs)), round(Math.max(...ys)), round(structure.height)] };
}

// Crush (m) of a face near body-frame coordinate s, for component checks (max over ±halfWidth).
export function crushNear(structure, zone, s, halfWidth = 0.15) {
  const face = structure.faces[zone];
  let worst = crushAt(face, s);
  face.coords.forEach((c, i) => { if (Math.abs(c - s) <= halfWidth) worst = Math.max(worst, face.crush[i]); });
  return worst;
}
