// Task 3 (G12 F0): line, arc and clothoid primitives with a per-point kappa(s) profile.
// New-file module: no existing module imports it, and the profile is an optional lane field that the
// engine never reads. Curvature is signed, left positive (G26 section 3.2).
//
// Stations. `centerline_profile.s_m` is the ANALYTIC horizontal arc length (kappa(s), the linearity checks
// and z(s) need it). It is NOT the engine's route station: the engine uses the cumulative 3D chord length
// of `centerline_m` (research/route-geometry.mjs:3-16, not exported). Every lane-change zone or station
// that the engine consumes must be computed from `engineStations`, never from `s_m` (ruling F0-T3a).
//
// Boundary points. kappa[i] and source[i] describe the element that STARTS at point i; on line and arc
// intervals kappa is constant over [s_i, s_i+1), so it must not be interpolated across a source change.
// `curvature_in_per_m[i]` is the limit of kappa from below s_i (the previous element's end curvature on
// an element boundary; equal to kappa[i] elsewhere).
//
// F0 approximations on offset lanes: z, grade_pct and superelevation are copied from the reference lane
// unchanged. A graded curve's true offset grade is grade/(1 - kappa d), and z ignores cross-slope.
//
// R12 binds every lane: chord spacing is tightened by `max_outward_offset_m` so lanes offset up to that
// distance to the outside of a curve stay within CHORD_TOLERANCE_M too.

export const CHORD_TOLERANCE_M = 0.05; // = SEAM_TOLERANCE_M, research/road-map.mjs:2

const SOURCES = ['line', 'arc', 'clothoid'];
// Composite Simpson sub-intervals per output interval: an integration accuracy choice, not a model value.
const SIMPSON_SUBINTERVALS = 64;

const finite = (v) => typeof v === 'number' && Number.isFinite(v);

function normaliseElement(el, index) {
  const where = `element ${index}`;
  if (el === null || typeof el !== 'object') throw new Error(`Invalid alignment ${where}: not an object`);
  if (!SOURCES.includes(el.kind)) throw new Error(`Invalid alignment ${where}: unknown kind ${String(el.kind)}`);
  if (!finite(el.length_m) || el.length_m <= 0) throw new Error(`Invalid alignment ${where}: length_m must be a positive finite number`);
  if (el.kind === 'line') return { kind: 'line', length_m: el.length_m, k0: 0, k1: 0 };
  if (el.kind === 'arc') {
    if (!finite(el.curvature_per_m)) throw new Error(`Invalid alignment ${where}: curvature_per_m must be finite`);
    return { kind: 'arc', length_m: el.length_m, k0: el.curvature_per_m, k1: el.curvature_per_m };
  }
  if (!finite(el.curvature_start_per_m) || !finite(el.curvature_end_per_m)) {
    throw new Error(`Invalid alignment ${where}: clothoid curvatures must be finite`);
  }
  return { kind: 'clothoid', length_m: el.length_m, k0: el.curvature_start_per_m, k1: el.curvature_end_per_m };
}

// Heading and curvature at distance u from the start of an element.
const headingAt = (h0, e, u) => h0 + e.k0 * u + ((e.k1 - e.k0) * u * u) / (2 * e.length_m);
const curvatureAt = (e, u) => e.k0 + ((e.k1 - e.k0) * u) / e.length_m;

// Integral of cos/sin(heading) over [ua, ub] of one element, composite Simpson.
function integrateStep(h0, e, ua, ub) {
  const n = SIMPSON_SUBINTERVALS;
  const h = (ub - ua) / n;
  let c = 0;
  let s = 0;
  for (let i = 0; i <= n; i += 1) {
    const th = headingAt(h0, e, ua + i * h);
    const w = i === 0 || i === n ? 1 : i % 2 === 1 ? 4 : 2;
    c += w * Math.cos(th);
    s += w * Math.sin(th);
  }
  return [(c * h) / 3, (s * h) / 3];
}

// Station of every point as the engine computes it: cumulative 3D chord length of the polyline
// (research/route-geometry.mjs:3-16). Accepts the point array, or any object with `centerline_m`.
export function engineStations(centerline) {
  const pts = Array.isArray(centerline) ? centerline : centerline?.centerline_m;
  if (!Array.isArray(pts) || pts.length === 0) throw new Error('Invalid polyline: centerline_m is required');
  const out = [0];
  for (let i = 1; i < pts.length; i += 1) {
    out.push(out[i - 1] + Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1], pts[i][2] - pts[i - 1][2]));
  }
  return out;
}

export function densifyAlignment(start, elements, { grade_pct = null, superelevation = null, max_outward_offset_m = 0 } = {}) {
  if (!finite(max_outward_offset_m) || max_outward_offset_m < 0) {
    throw new Error('Invalid alignment: max_outward_offset_m must be a finite number of at least 0');
  }
  if (start === null || typeof start !== 'object' || !finite(start.x) || !finite(start.y) || !finite(start.z) || !finite(start.heading_rad)) {
    throw new Error('Invalid alignment start: x, y, z and heading_rad must be finite');
  }
  if (!Array.isArray(elements) || elements.length === 0) throw new Error('Invalid alignment: at least one element is required');
  const els = elements.map(normaliseElement);

  const pts = [];
  const s_m = [];
  const kappa = [];
  const kappaIn = [];
  const source = [];
  const heading = [];

  let x = start.x;
  let y = start.y;
  let h0 = start.heading_rad; // heading at the start of the current element
  let sBase = 0;
  let prevEnd = 0;
  for (const e of els) {
    const kMax = Math.max(Math.abs(e.k0), Math.abs(e.k1));
    // The sagitta of a lane offset outward by d scales by (1 + kappa d), hence the factor.
    const spacing = kMax === 0 ? e.length_m
      : Math.min(e.length_m, Math.sqrt((8 * CHORD_TOLERANCE_M) / (kMax * (1 + kMax * max_outward_offset_m))));
    const steps = Math.max(1, Math.ceil(e.length_m / spacing));
    for (let i = 0; i < steps; i += 1) {
      // The point at the start of each element belongs to that element (forward-looking).
      const u = (i * e.length_m) / steps;
      pts.push([x, y, 0]);
      s_m.push(sBase + u);
      kappa.push(curvatureAt(e, u));
      kappaIn.push(i === 0 && sBase > 0 ? prevEnd : curvatureAt(e, u));
      source.push(e.kind);
      heading.push(headingAt(h0, e, u));
      const [dx, dy] = integrateStep(h0, e, u, ((i + 1) * e.length_m) / steps);
      x += dx;
      y += dy;
    }
    // Exact end heading of the element: h0 + L (k0 + k1) / 2.
    h0 = headingAt(h0, e, e.length_m);
    sBase += e.length_m;
    prevEnd = e.k1;
  }
  const last = els[els.length - 1];
  pts.push([x, y, 0]);
  s_m.push(sBase);
  kappa.push(last.k1);
  kappaIn.push(last.k1);
  source.push(last.kind);
  heading.push(h0);

  // z integrates grade over s with Simpson on each output interval (exact for constant and linear grade).
  let gradeArr = null;
  if (grade_pct !== null) {
    if (typeof grade_pct !== 'function') throw new Error('Invalid alignment: grade_pct must be a function of s');
    gradeArr = s_m.map((s) => grade_pct(s));
    if (!gradeArr.every(finite)) throw new Error('Invalid alignment: grade_pct returned a non-finite value');
  }
  let z = start.z;
  pts[0][2] = z;
  if (gradeArr) {
    for (let i = 1; i < pts.length; i += 1) {
      const ds = s_m[i] - s_m[i - 1];
      const gm = grade_pct((s_m[i] + s_m[i - 1]) / 2);
      if (!finite(gm)) throw new Error('Invalid alignment: grade_pct returned a non-finite value');
      z += (ds * (gradeArr[i - 1] + 4 * gm + gradeArr[i])) / 600; // percent to fraction: /100, Simpson: /6
      pts[i][2] = z;
    }
  } else {
    for (const p of pts) p[2] = z;
  }

  let superArr = null;
  if (superelevation !== null) {
    if (typeof superelevation !== 'function') throw new Error('Invalid alignment: superelevation must be a function of s');
    superArr = s_m.map((s) => superelevation(s));
    if (!superArr.every(finite)) throw new Error('Invalid alignment: superelevation returned a non-finite value');
  }

  return {
    centerline_m: pts,
    centerline_profile: {
      s_m,
      curvature_per_m: kappa,
      curvature_in_per_m: kappaIn,
      source,
      superelevation: superArr,
      grade_pct: gradeArr,
      // Extra per-point array beyond the planned shape: offsetAlignment needs the tangent direction.
      heading_rad: heading,
      max_outward_offset_m
    },
    length_m: sBase
  };
}

export function offsetAlignment(densified, lateral_m) {
  if (!finite(lateral_m)) throw new Error('Invalid offset: lateral_m must be finite');
  const prof = densified?.centerline_profile;
  const pts = densified?.centerline_m;
  if (!prof || !Array.isArray(pts) || !Array.isArray(prof.heading_rad) || prof.heading_rad.length !== pts.length
    || !Array.isArray(prof.curvature_in_per_m) || prof.curvature_in_per_m.length !== pts.length) {
    throw new Error('Invalid offset: densified alignment with heading_rad and curvature_in_per_m is required');
  }
  const d = lateral_m;
  const maxOut = prof.max_outward_offset_m ?? 0;
  const out = [];
  const kappa = [];
  const kappaIn = [];
  const s_m = [];
  let outward = false;
  for (let i = 0; i < pts.length; i += 1) {
    // Both sides of an element boundary: the outgoing curvature and the incoming (previous element end).
    for (const k of [prof.curvature_per_m[i], prof.curvature_in_per_m[i]]) {
      if (!(1 - k * d > 0)) throw new Error(`Invalid offset: ${d} m reaches the centre of curvature at point ${i}`);
      if (k * d < 0) outward = true;
    }
    const k = prof.curvature_per_m[i];
    const th = prof.heading_rad[i];
    out.push([pts[i][0] - d * Math.sin(th), pts[i][1] + d * Math.cos(th), pts[i][2]]);
    kappa.push(k / (1 - k * d));
    kappaIn.push(prof.curvature_in_per_m[i] / (1 - prof.curvature_in_per_m[i] * d));
    // Offset arc length: ds' = (1 - kappa d) ds, so s' = s - d (theta - theta0), exact.
    s_m.push(prof.s_m[i] - d * (th - prof.heading_rad[0]));
  }
  if (outward && Math.abs(d) > maxOut) {
    throw new Error(`Invalid offset: outward offset ${Math.abs(d)} m exceeds max_outward_offset_m ${maxOut} the alignment was densified for`);
  }
  for (let i = 1; i < s_m.length; i += 1) {
    if (!(s_m[i] > s_m[i - 1])) throw new Error(`Invalid offset: ${d} m reaches the centre of curvature (arc length folds back at point ${i})`);
  }
  return {
    centerline_m: out,
    centerline_profile: {
      s_m,
      curvature_per_m: kappa,
      curvature_in_per_m: kappaIn,
      source: [...prof.source],
      superelevation: prof.superelevation === null ? null : [...prof.superelevation],
      grade_pct: prof.grade_pct === null ? null : [...prof.grade_pct],
      heading_rad: [...prof.heading_rad],
      // An outward offset spends the densification budget; an inward one leaves it unchanged (M7).
      // `outward` is one flag for the whole alignment, so on a reverse curve any offset spends the budget for both directions.
      // That is conservative: a valid return offset may be rejected, never a too-wide one accepted.
      max_outward_offset_m: outward ? Math.max(0, maxOut - Math.abs(d)) : maxOut
    },
    length_m: s_m[s_m.length - 1]
  };
}

export function validateCenterlineProfile(lane) {
  const bad = () => new Error(`Invalid centerline profile: ${lane?.id}`);
  const pts = lane?.centerline_m;
  const prof = lane?.centerline_profile;
  if (!Array.isArray(pts) || prof === null || typeof prof !== 'object') throw bad();
  const n = pts.length;
  if (n < 2) throw bad();
  for (const p of pts) if (!Array.isArray(p) || p.length !== 3 || !p.every(finite)) throw bad();
  const numeric = (a) => Array.isArray(a) && a.length === n && a.every(finite);
  if (!numeric(prof.s_m) || !numeric(prof.curvature_per_m)) throw bad();
  if (!Array.isArray(prof.source) || prof.source.length !== n || !prof.source.every((s) => SOURCES.includes(s))) throw bad();
  for (const key of ['superelevation', 'grade_pct']) {
    if (prof[key] !== null && !numeric(prof[key])) throw bad();
  }
  for (const key of ['heading_rad', 'curvature_in_per_m']) {
    if (prof[key] !== undefined && !numeric(prof[key])) throw bad();
  }
  if (prof.max_outward_offset_m !== undefined && !(finite(prof.max_outward_offset_m) && prof.max_outward_offset_m >= 0)) throw bad();
  if (prof.s_m[0] !== 0) throw bad();
  for (let i = 1; i < n; i += 1) if (!(prof.s_m[i] > prof.s_m[i - 1])) throw bad();
}
