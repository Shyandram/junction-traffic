// Polyline -> OpenDRIVE planView (line / arc / paramPoly3) plus a piecewise-linear elevation profile.
//
// The Junction core describes every lane and every junction movement as a 3D polyline (map.json, ENU, metres) and its vehicles move
// along the straight chords of that polyline. OpenDRIVE wants a G1-continuous reference curve. Two modes:
//   "faithful" (default): chords stay straight `line`s, concyclic runs become `arc`s, and every heading kink between two lines is
//                         rounded by a tangent fillet arc whose deviation from the polyline vertex is at most FILLET_DEV_M.
//                         No paramPoly3. The exported curve never leaves the polyline by more than FILLET_DEV_M.
//   "smooth":             the segmentation below with cubic Hermite `paramPoly3` pieces, exact at vertices but free between them
//                         (it can bulge by about chord*deflection/4 on long chords), so vehicles moving on chords may leave it.
// The "smooth" segmentation is:
//   1. runs of collinear vertices      -> one `line`
//   2. runs of >= 4 concyclic vertices -> one `arc` (circle through the run ends; every vertex within ARC_TOL_M of it)
//   3. every other chord               -> one `paramPoly3` cubic Hermite piece (exact at both vertices)
// Every primitive starts and ends exactly on a source vertex, so the exported curve passes through every input vertex (up to the
// arc tolerance for vertices inside an arc run). Tangents at vertices come from the neighbouring line/arc primitive when there is
// one, otherwise from the circumscribed circle of three neighbouring vertices. Where a line and an arc meet without being
// tangent (> HEADING_TOL_RAD) the boundary chord is demoted to a Hermite piece so the curve stays G1.

export const LINE_TOL_RAD = 1e-5; // chord direction change below this counts as straight
export const ARC_TOL_M = 0.005; // [assumption] max vertex distance from the fitted circle; far below lane width (3.25 m) and the 0.05 m seam tolerance of research/road-map.mjs
export const FILLET_DEV_M = 0.05; // [assumption] max distance between a polyline vertex and its rounding arc ("faithful" mode); equals SEAM_TOLERANCE_M of research/road-map.mjs
export const FILLET_MIN_RADIUS_M = 5; // [assumption] smallest rounding radius for a kink between two straight chords; below it a lane (3.25 m wide) would fold. Larger kinks therefore deviate more than FILLET_DEV_M (reported)
export const HEADING_TOL_RAD = 5e-4; // line/arc boundary heading mismatch above this triggers demotion to a Hermite piece
const MIN_ARC_POINTS = 4;
const MAX_KINK_RAD = 1.3; // a Hermite piece whose tangent deviates from its chord by more than this is replaced by a straight line (reported)

const TWO_PI = 2 * Math.PI;
const wrap = a => { let x = a % TWO_PI; if (x > Math.PI) x -= TWO_PI; else if (x <= -Math.PI) x += TWO_PI; return x; };
const dist2 = (a, b) => Math.hypot(a[0] - b[0], a[1] - b[1]);

export function dedupe(points, eps = 1e-6) {
  const out = [];
  for (const p of points) if (!out.length || Math.hypot(p[0] - out.at(-1)[0], p[1] - out.at(-1)[1]) > eps) out.push([p[0], p[1], p[2] ?? 0]);
  return out;
}

function circumcircle(a, b, c) {
  const d = 2 * (a[0] * (b[1] - c[1]) + b[0] * (c[1] - a[1]) + c[0] * (a[1] - b[1]));
  const scale = Math.max(dist2(a, b), dist2(b, c), dist2(a, c));
  if (!(Math.abs(d) > 1e-12 * scale * scale)) return null;
  const a2 = a[0] * a[0] + a[1] * a[1], b2 = b[0] * b[0] + b[1] * b[1], c2 = c[0] * c[0] + c[1] * c[1];
  const cx = (a2 * (b[1] - c[1]) + b2 * (c[1] - a[1]) + c2 * (a[1] - b[1])) / d;
  const cy = (a2 * (c[0] - b[0]) + b2 * (a[0] - c[0]) + c2 * (b[0] - a[0])) / d;
  return { cx, cy, r: Math.hypot(a[0] - cx, a[1] - cy) };
}

// heading of travel at point `at` of the circle through a,b,c, oriented along a -> c
function circleTangent(circle, at, a, c) {
  const rx = at[0] - circle.cx, ry = at[1] - circle.cy;
  let tx = -ry, ty = rx;
  if (tx * (c[0] - a[0]) + ty * (c[1] - a[1]) < 0) { tx = -tx; ty = -ty; }
  return Math.atan2(ty, tx);
}

function chordHeading(a, b) { return Math.atan2(b[1] - a[1], b[0] - a[0]); }

// longest line run starting at chord i: last vertex index j (j >= i + 1)
function lineRun(pts, i) {
  const h0 = chordHeading(pts[i], pts[i + 1]);
  let j = i + 1;
  while (j + 1 < pts.length && Math.abs(wrap(chordHeading(pts[j], pts[j + 1]) - h0)) < LINE_TOL_RAD) j++;
  return j;
}

function arcFit(pts, i, j) {
  const m = Math.floor((i + j) / 2);
  const circle = circumcircle(pts[i], pts[m], pts[j]);
  if (!circle) return null;
  let sweep = 0, sign = 0;
  for (let k = i; k < j; k++) {
    const a0 = Math.atan2(pts[k][1] - circle.cy, pts[k][0] - circle.cx);
    const a1 = Math.atan2(pts[k + 1][1] - circle.cy, pts[k + 1][0] - circle.cx);
    const step = wrap(a1 - a0);
    if (step === 0 || (sign !== 0 && Math.sign(step) !== sign) || Math.abs(step) >= Math.PI * 0.75) return null;
    sign = Math.sign(step);
    sweep += step;
  }
  if (Math.abs(sweep) > 1.9 * Math.PI) return null;
  for (let k = i; k <= j; k++) if (Math.abs(Math.hypot(pts[k][0] - circle.cx, pts[k][1] - circle.cy) - circle.r) > ARC_TOL_M) return null;
  const tStart = circleTangent(circle, pts[i], pts[i], pts[j]);
  const tEnd = tStart + sweep;
  return { circle, sweep, tStart, tEnd, curvature: sign / circle.r, length: circle.r * Math.abs(sweep) };
}

// longest arc run starting at vertex i (last vertex j >= i + 3) or null
function arcRun(pts, i) {
  let best = null;
  for (let j = i + MIN_ARC_POINTS - 1; j < pts.length; j++) {
    const fit = arcFit(pts, i, j);
    if (!fit) { if (best) break; else continue; }
    best = { j, fit };
  }
  return best;
}

function segmentPolyline(pts) {
  const n = pts.length;
  const prims = [];
  let i = 0;
  while (i < n - 1) {
    const lj = lineRun(pts, i);
    const arc = i + MIN_ARC_POINTS - 1 < n ? arcRun(pts, i) : null;
    if (arc && arc.j - i > lj - i) { prims.push({ kind: "arc", i, j: arc.j, fit: arc.fit }); i = arc.j; }
    else if (lj - i >= 2) { prims.push({ kind: "line", i, j: lj }); i = lj; }
    else { prims.push({ kind: "free", i, j: i + 1 }); i += 1; }
  }
  return prims;
}

const startTangent = (p, pts) => p.kind === "line" ? chordHeading(pts[p.i], pts[p.j]) : p.kind === "arc" ? p.fit.tStart : null;
const endTangent = (p, pts) => p.kind === "line" ? chordHeading(pts[p.i], pts[p.j]) : p.kind === "arc" ? p.fit.tEnd : null;

// arc tangent at an interior vertex k of an arc primitive (for demotion splits)
function arcTangentAt(p, pts, k) { return circleTangent(p.fit.circle, pts[k], pts[p.i], pts[p.j]); }

function resolveBoundaries(prims, pts) {
  // demote boundary chords until every line/arc to line/arc boundary is G1 within HEADING_TOL_RAD
  for (let guard = 0; guard < 4 * pts.length + 8; guard++) {
    let changed = false;
    for (let k = 0; k + 1 < prims.length; k++) {
      const a = prims[k], b = prims[k + 1];
      const ta = endTangent(a, pts), tb = startTangent(b, pts);
      if (ta === null || tb === null || Math.abs(wrap(ta - tb)) <= HEADING_TOL_RAD) continue;
      // demote the shorter side's boundary chord to a free piece
      const la = a.j - a.i, lb = b.j - b.i;
      const victim = la <= lb ? k : k + 1;
      const v = prims[victim];
      if (victim === k) { // last chord of a
        if (v.j - v.i === 1) v.kind = "free";
        else { const last = { kind: "free", i: v.j - 1, j: v.j }; shrink(v, v.i, v.j - 1, pts); prims.splice(k + 1, 0, last); }
      } else { // first chord of b
        if (v.j - v.i === 1) v.kind = "free";
        else { const first = { kind: "free", i: v.i, j: v.i + 1 }; shrink(v, v.i + 1, v.j, pts); prims.splice(k + 1, 0, first); }
      }
      changed = true;
      break;
    }
    if (!changed) return;
  }
}

// re-fit a line/arc primitive on a vertex sub-range; collapses to free chords when it is too short
function shrink(p, i, j, pts) {
  p.i = i; p.j = j;
  if (p.kind === "line") { if (j - i < 1) p.kind = "free"; return; }
  const fit = j - i + 1 >= MIN_ARC_POINTS ? arcFit(pts, i, j) : null;
  if (fit) p.fit = fit; else p.kind = "free";
}

function splitFreeArcs(prims) {
  // a demoted multi-chord primitive that became "free" must be split into single chords
  const out = [];
  for (const p of prims) {
    if (p.kind === "free" && p.j - p.i > 1) for (let k = p.i; k < p.j; k++) out.push({ kind: "free", i: k, j: k + 1 });
    else out.push(p);
  }
  return out;
}

function vertexTangents(prims, pts) {
  const n = pts.length;
  const tan = new Array(n).fill(null);
  for (const p of prims) {
    const ts = startTangent(p, pts), te = endTangent(p, pts);
    if (ts !== null) tan[p.i] ??= ts;
    if (te !== null) tan[p.j] ??= te;
  }
  // an end chord whose other end is fixed by a line/arc: mirror that tangent about the chord (a circular arc, or a line when straight)
  if (tan[0] === null && tan[1] !== null) tan[0] = wrap(2 * chordHeading(pts[0], pts[1]) - tan[1]);
  if (tan[n - 1] === null && tan[n - 2] !== null) tan[n - 1] = wrap(2 * chordHeading(pts[n - 2], pts[n - 1]) - tan[n - 2]);
  for (let k = 0; k < n; k++) {
    if (tan[k] !== null) continue;
    const a = pts[Math.max(0, k - 1)], b = pts[k], c = pts[Math.min(n - 1, k + 1)];
    if (n === 2) { tan[k] = chordHeading(pts[0], pts[1]); continue; }
    let first = a, mid = b, last = c;
    if (k === 0) { first = pts[0]; mid = pts[1]; last = pts[2]; } else if (k === n - 1) { first = pts[n - 3]; mid = pts[n - 2]; last = pts[n - 1]; }
    const circle = circumcircle(first, mid, last);
    const h = circle ? circleTangent(circle, b, first, last) : chordHeading(first, last);
    // keep the estimate inside the fan of the adjacent chords (an interior circle tangent always is; ends are extrapolated)
    tan[k] = h;
  }
  return tan;
}


// ---- "faithful" mode: straight chords, exact arcs, tangent fillets at line-line kinks ----
function fitFaithful(pts) {
  const n = pts.length;
  const notes = [];
  const prims = segmentPolyline(pts).map(p => (p.kind === "free" ? { kind: "line", i: p.i, j: p.j } : p));
  // fillet size per vertex between two line primitives
  const joint = new Map(); // vertex index -> { T, R, phi, sign, uIn, uOut }
  for (let k = 0; k + 1 < prims.length; k++) {
    const a = prims[k], b = prims[k + 1], v = a.j;
    const ta = endTangent(a, pts) ?? chordHeading(pts[a.i], pts[a.j]);
    const tb = startTangent(b, pts) ?? chordHeading(pts[b.i], pts[b.j]);
    const phi = wrap(tb - ta);
    if (Math.abs(phi) <= HEADING_TOL_RAD) continue;
    if (a.kind === "line" && b.kind === "line") {
      const half = Math.abs(phi) / 2;
      const desired = Math.max(FILLET_DEV_M / (1 / Math.cos(half) - 1), FILLET_MIN_RADIUS_M) * Math.tan(half);
      joint.set(v, { phi, sign: Math.sign(phi), ta, tb, desired });
    } else notes.push({ code: "heading_kink", vertex: v, kink_rad: Math.abs(phi) });
  }
  let maxDeviation = 0;
  const lineLen = p => dist2(pts[p.i], pts[p.j]);
  for (const [v, jt] of joint) {
    const before = prims.find(p => p.j === v), after = prims.find(p => p.i === v);
    // each fillet may use at most half of each adjacent line, so neighbouring fillets never overlap
    jt.T = Math.min(jt.desired, 0.5 * lineLen(before), 0.5 * lineLen(after));
    jt.R = jt.T / Math.tan(Math.abs(jt.phi) / 2);
    jt.deviation = jt.R * (1 / Math.cos(Math.abs(jt.phi) / 2) - 1);
    maxDeviation = Math.max(maxDeviation, jt.deviation);
  }
  const elements = [];
  const knotS = new Array(n).fill(0);
  let s = 0;
  const push = e => { elements.push({ s, ...e }); s += e.length; };
  for (const p of prims) {
    if (p.kind === "arc") {
      const f = p.fit;
      push({ type: "arc", x: pts[p.i][0], y: pts[p.i][1], hdg: f.tStart, curvature: f.curvature, length: f.length });
      for (let k = p.i; k <= p.j; k++) {
        const ang = Math.abs(wrap(Math.atan2(pts[k][1] - f.circle.cy, pts[k][0] - f.circle.cx) - Math.atan2(pts[p.i][1] - f.circle.cy, pts[p.i][0] - f.circle.cx)));
        knotS[k] = k === p.i ? elements.at(-1).s : k === p.j ? s : elements.at(-1).s + f.circle.r * Math.min(ang, 2 * Math.PI - ang);
      }
      continue;
    }
    const a = pts[p.i], b = pts[p.j];
    const h = chordHeading(a, b), L = dist2(a, b);
    const tin = joint.get(p.i)?.T ?? 0, tout = joint.get(p.j)?.T ?? 0;
    const sx = a[0] + tin * Math.cos(h), sy = a[1] + tin * Math.sin(h);
    const start = s;
    push({ type: "line", x: sx, y: sy, hdg: h, length: L - tin - tout });
    for (let k = p.i; k < p.j; k++) if (!(k === p.i && joint.has(k))) knotS[k] = start + Math.max(0, dist2(pts[k], pts[p.i]) - tin);
    const jt = joint.get(p.j);
    if (jt) {
      const ex = b[0] - jt.T * Math.cos(h), ey = b[1] - jt.T * Math.sin(h);
      const arcLen = jt.R * Math.abs(jt.phi);
      push({ type: "arc", x: ex, y: ey, hdg: h, curvature: jt.sign / jt.R, length: arcLen, fillet: true }); // fillet: marks the rounding arc so the exporter can find it
      knotS[p.j] = s - arcLen / 2;
    } else knotS[p.j] = s;
  }
  const elevation = [];
  for (let k = 0; k + 1 < n; k++) {
    const ds = knotS[k + 1] - knotS[k];
    const b = ds > 0 ? (pts[k + 1][2] - pts[k][2]) / ds : 0;
    const prev = elevation.at(-1);
    if (prev && Math.abs(prev.b - b) < 1e-9 && Math.abs(prev.a + prev.b * (knotS[k] - prev.s) - pts[k][2]) < 1e-9) continue;
    elevation.push({ s: knotS[k], a: pts[k][2], b });
  }
  // merge neighbouring collinear lines (e.g. pieces split by a primitive boundary with no kink)
  const merged = [];
  for (const e of elements) {
    const last = merged.at(-1);
    if (e.length <= 1e-9) continue;
    if (last && last.type === "line" && e.type === "line" && Math.abs(wrap(last.hdg - e.hdg)) < LINE_TOL_RAD) { last.length += e.length; continue; }
    merged.push({ ...e });
  }
  let acc = 0;
  for (const e of merged) { e.s = acc; acc += e.length; }
  const counts = { line: 0, arc: 0, paramPoly3: 0 };
  for (const g of merged) counts[g.type]++;
  return { geometries: merged, length: acc, elevation, vertexS: knotS, counts, notes, points: pts, maxDeviation };
}

// Gauss-Legendre 8-point nodes on [0,1]
const GL_X = [0.019855071751232, 0.101666761293187, 0.237233795041836, 0.408282678752175, 0.591717321247825, 0.762766204958164, 0.898333238706813, 0.980144928248768];
const GL_W = [0.050614268145188, 0.111190517226687, 0.156853322938943, 0.181341891689181, 0.181341891689181, 0.156853322938943, 0.111190517226687, 0.050614268145188];

function hermitePiece(a, b, ta, tb, notes) {
  const dx = b[0] - a[0], dy = b[1] - a[1];
  const L = Math.hypot(dx, dy);
  const ch = Math.atan2(dy, dx);
  const da = wrap(ch - ta), db = wrap(tb - ch);
  if (Math.abs(da) < LINE_TOL_RAD && Math.abs(db) < LINE_TOL_RAD) return { type: "line", hdg: ch, length: L };
  if (Math.abs(da - db) < 2e-4 && Math.abs(da) < MAX_KINK_RAD) { // symmetric tangents: a circular arc through both vertices
    const delta = (da + db) / 2;
    return { type: "arc", hdg: ta, curvature: 2 * Math.sin(delta) / L, length: L * delta / Math.sin(delta) };
  }
  if (Math.max(Math.abs(wrap(ta - ch)), Math.abs(wrap(tb - ch))) > MAX_KINK_RAD) {
    notes.push({ code: "kink_replaced_by_line", chord_m: L });
    return { type: "line", hdg: ch, length: L };
  }
  const cos = Math.cos(ta), sin = Math.sin(ta);
  const U = dx * cos + dy * sin, V = -dx * sin + dy * cos;
  const beta = wrap(tb - ta);
  const m = L;
  const cu = [0, m, -2 * m + 3 * U - m * Math.cos(beta), m - 2 * U + m * Math.cos(beta)];
  const cv = [0, 0, 3 * V - m * Math.sin(beta), -2 * V + m * Math.sin(beta)];
  let length = 0;
  for (let q = 0; q < GL_X.length; q++) {
    const p = GL_X[q];
    const du = cu[1] + 2 * cu[2] * p + 3 * cu[3] * p * p, dv = cv[1] + 2 * cv[2] * p + 3 * cv[3] * p * p;
    length += GL_W[q] * Math.hypot(du, dv);
  }
  return { type: "paramPoly3", hdg: ta, length, aU: cu[0], bU: cu[1], cU: cu[2], dU: cu[3], aV: cv[0], bV: cv[1], cV: cv[2], dV: cv[3] };
}

/**
 * @param {number[][]} input 3D polyline [x, y, z]
 * @returns {{ geometries: object[], length: number, elevation: {s:number,a:number,b:number}[], vertexS: number[], counts: object, notes: object[] }}
 */
export function fitPolyline(input, options = {}) {
  const pts = dedupe(input);
  if (pts.length < 2) throw new Error("fitPolyline needs at least two distinct points");
  if ((options.mode ?? "faithful") === "faithful") return fitFaithful(pts);
  const notes = [];
  let prims = segmentPolyline(pts);
  resolveBoundaries(prims, pts);
  prims = splitFreeArcs(prims);
  const tan = vertexTangents(prims, pts);

  // expand to elements with their vertex ranges
  let elements = prims.map(p => {
    const a = pts[p.i], b = pts[p.j];
    if (p.kind === "line") return { i: p.i, j: p.j, type: "line", hdg: chordHeading(a, b), length: dist2(a, b) };
    if (p.kind === "arc") return { i: p.i, j: p.j, type: "arc", hdg: p.fit.tStart, curvature: p.fit.curvature, length: p.fit.length };
    return { i: p.i, j: p.j, ...hermitePiece(a, b, tan[p.i], tan[p.j], notes) };
  });
  // merge neighbouring lines with the same heading and neighbouring arcs with the same curvature
  const merged = [];
  for (const e of elements) {
    const last = merged.at(-1);
    if (last && last.type === "line" && e.type === "line" && Math.abs(wrap(last.hdg - e.hdg)) < LINE_TOL_RAD) {
      last.j = e.j; last.length += e.length; continue;
    }
    if (last && last.type === "arc" && e.type === "arc" && Math.abs(last.curvature - e.curvature) <= 1e-9 * Math.max(1, Math.abs(e.curvature)) &&
      Math.abs(wrap(last.hdg + last.curvature * last.length - e.hdg)) < 1e-6) {
      last.j = e.j; last.length += e.length; continue;
    }
    merged.push({ ...e });
  }
  elements = merged;
  let s = 0;
  const geometries = elements.map(e => {
    const g = { s, x: pts[e.i][0], y: pts[e.i][1], hdg: e.hdg, length: e.length, type: e.type, i: e.i, j: e.j };
    if (e.type === "arc") g.curvature = e.curvature;
    if (e.type === "paramPoly3") for (const key of ["aU", "bU", "cU", "dU", "aV", "bV", "cV", "dV"]) g[key] = e[key];
    s += e.length;
    return g;
  });
  // station of every source vertex along the fitted curve (vertices strictly inside a merged run are interpolated by chord share)
  const vertexS = new Array(pts.length).fill(0);
  for (const g of geometries) {
    vertexS[g.i] = g.s;
    vertexS[g.j] = g.s + g.length;
    let chordTotal = 0;
    for (let k = g.i; k < g.j; k++) chordTotal += dist2(pts[k], pts[k + 1]);
    let acc = 0;
    for (let k = g.i + 1; k < g.j; k++) { acc += dist2(pts[k - 1], pts[k]); vertexS[k] = g.s + g.length * (acc / chordTotal); }
  }
  // elevation: linear between source vertices, adjacent equal slopes merged
  const elevation = [];
  for (let k = 0; k + 1 < pts.length; k++) {
    const ds = vertexS[k + 1] - vertexS[k];
    const b = ds > 0 ? (pts[k + 1][2] - pts[k][2]) / ds : 0;
    const prev = elevation.at(-1);
    if (prev && Math.abs(prev.b - b) < 1e-9 && Math.abs(prev.a + prev.b * (vertexS[k] - prev.s) - pts[k][2]) < 1e-9) continue;
    elevation.push({ s: vertexS[k], a: pts[k][2], b });
  }
  const counts = { line: 0, arc: 0, paramPoly3: 0 };
  for (const g of geometries) counts[g.type]++;
  return { geometries, length: s, elevation, vertexS, counts, notes, points: pts };
}

// ---- evaluation (used by tests and by the exporter's self check; independent of the importer) ----

export function evalGeometry(g, ds) {
  if (g.type === "line") return { x: g.x + ds * Math.cos(g.hdg), y: g.y + ds * Math.sin(g.hdg), hdg: g.hdg };
  if (g.type === "arc") {
    const k = g.curvature, a = g.hdg + k * ds;
    return { x: g.x + (Math.sin(a) - Math.sin(g.hdg)) / k, y: g.y - (Math.cos(a) - Math.cos(g.hdg)) / k, hdg: a };
  }
  // paramPoly3, normalized p: sample the arc length by inverting the cumulative length numerically
  const p = paramForArcLength(g, ds);
  const u = g.aU + g.bU * p + g.cU * p * p + g.dU * p ** 3, v = g.aV + g.bV * p + g.cV * p * p + g.dV * p ** 3;
  const du = g.bU + 2 * g.cU * p + 3 * g.dU * p * p, dv = g.bV + 2 * g.cV * p + 3 * g.dV * p * p;
  const c = Math.cos(g.hdg), s = Math.sin(g.hdg);
  return { x: g.x + u * c - v * s, y: g.y + u * s + v * c, hdg: g.hdg + Math.atan2(dv, du) };
}

function speed(g, p) {
  const du = g.bU + 2 * g.cU * p + 3 * g.dU * p * p, dv = g.bV + 2 * g.cV * p + 3 * g.dV * p * p;
  return Math.hypot(du, dv);
}

function cumulative(g, p) {
  let total = 0;
  for (let q = 0; q < GL_X.length; q++) total += GL_W[q] * p * speed(g, GL_X[q] * p);
  return total;
}

function paramForArcLength(g, ds) {
  const target = Math.min(Math.max(ds, 0), g.length);
  let lo = 0, hi = 1;
  const total = cumulative(g, 1);
  const goal = target / g.length * total;
  for (let k = 0; k < 60; k++) { const mid = (lo + hi) / 2; if (cumulative(g, mid) < goal) lo = mid; else hi = mid; }
  return (lo + hi) / 2;
}

export function evalPlan(geometries, s) {
  let g = geometries.at(-1);
  for (const candidate of geometries) if (s < candidate.s + candidate.length) { g = candidate; break; }
  return evalGeometry(g, Math.min(Math.max(s - g.s, 0), g.length));
}

export function evalElevation(elevation, s) {
  let e = elevation[0];
  for (const row of elevation) if (row.s <= s + 1e-12) e = row;
  return e.a + e.b * (s - e.s);
}
