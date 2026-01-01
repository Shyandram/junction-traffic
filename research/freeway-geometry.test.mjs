// Task 3 (G12 F0): geometry primitives. Expected values are analytic or come from an independent
// reference integration inside this file, never from the module under test.
import test from 'node:test';
import assert from 'node:assert/strict';
import { compileRoutes } from './route-geometry.mjs';
import {
  CHORD_TOLERANCE_M,
  densifyAlignment,
  engineStations,
  offsetAlignment,
  validateCenterlineProfile
} from './freeway-geometry.mjs';

const ORIGIN = { x: 0, y: 0, z: 0, heading_rad: 0 }; // test fixture, not a model value

// Independent reference: the analytic clothoid (arc when k0 == k1), sampled finely and offset by d to the left.
function analyticCurve({ h0 = 0, k0, k1, L, d = 0, n = 4000 }) {
  const pts = [];
  let x = 0, y = 0;
  const ds = L / n;
  for (let i = 0; i <= n; i += 1) {
    const s = i * ds;
    const th = h0 + k0 * s + ((k1 - k0) * s * s) / (2 * L);
    pts.push([x - d * Math.sin(th), y + d * Math.cos(th)]);
    const sm = s + ds / 2;
    const tm = h0 + k0 * sm + ((k1 - k0) * sm * sm) / (2 * L);
    x += Math.cos(tm) * ds;
    y += Math.sin(tm) * ds;
  }
  return pts;
}
function distToPolyline(p, poly) {
  let best = Infinity;
  for (let i = 1; i < poly.length; i += 1) {
    const [ax, ay] = poly[i - 1], [bx, by] = poly[i];
    const vx = bx - ax, vy = by - ay;
    const t = Math.max(0, Math.min(1, ((p[0] - ax) * vx + (p[1] - ay) * vy) / (vx * vx + vy * vy)));
    best = Math.min(best, Math.hypot(p[0] - ax - t * vx, p[1] - ay - t * vy));
  }
  return best;
}
// Largest distance of 19 interior samples of every chord to the analytic curve.
function maxChordDeviation(pts, analytic) {
  let worst = 0;
  for (let i = 1; i < pts.length; i += 1) {
    for (let j = 1; j <= 19; j += 1) {
      const t = j / 20; // test fixture, not a model value
      const q = [pts[i - 1][0] + t * (pts[i][0] - pts[i - 1][0]), pts[i - 1][1] + t * (pts[i][1] - pts[i - 1][1])];
      worst = Math.max(worst, distToPolyline(q, analytic));
    }
  }
  return worst;
}
// Position on a polyline at a station (engine stations), and the unit direction of its last segment.
function pointAtStation(pts, stations, s) {
  let i = 1;
  while (i < stations.length - 1 && stations[i] < s) i += 1;
  const f = (s - stations[i - 1]) / (stations[i] - stations[i - 1]);
  return pts[i - 1].map((v, k) => v + f * (pts[i][k] - v));
}
function mapStation(from, to, s) {
  let i = 1;
  while (i < from.length - 1 && from[i] < s) i += 1;
  const f = (s - from[i - 1]) / (from[i] - from[i - 1]);
  return to[i - 1] + f * (to[i] - to[i - 1]);
}

test('CHORD_TOLERANCE_M is the repo seam tolerance (R12)', () => {
  assert.equal(CHORD_TOLERANCE_M, 0.05);
});

test('a line is two points with zero curvature', () => {
  const d = densifyAlignment(ORIGIN, [{ kind: 'line', length_m: 250 }]); // test fixture, not a model value
  assert.equal(d.centerline_m.length, 2);
  assert.deepEqual(d.centerline_m[0], [0, 0, 0]);
  assert.ok(Math.abs(d.centerline_m[1][0] - 250) < 1e-9);
  assert.ok(Math.abs(d.centerline_m[1][1]) < 1e-9);
  assert.deepEqual(d.centerline_profile.curvature_per_m, [0, 0]);
  assert.deepEqual(d.centerline_profile.s_m, [0, 250]);
  assert.deepEqual(d.centerline_profile.source, ['line', 'line']);
  assert.equal(d.centerline_profile.superelevation, null);
  assert.equal(d.centerline_profile.grade_pct, null);
  assert.equal(d.length_m, 250);
});

test('an arc stays within the chord tolerance', () => {
  const R = 100; // test fixture, not a model value
  const d = densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: (Math.PI / 2) * R, curvature_per_m: 1 / R }]);
  const pts = d.centerline_m;
  assert.ok(pts.length > 2);
  // Left-positive curvature from heading 0: the centre is at (0, R).
  for (const [x, y] of pts) assert.ok(Math.abs(Math.hypot(x, y - R) - R) < 1e-9);
  for (let i = 1; i < pts.length; i += 1) {
    const c = Math.hypot(pts[i][0] - pts[i - 1][0], pts[i][1] - pts[i - 1][1]);
    const sagitta = R - Math.sqrt(R * R - (c / 2) ** 2);
    assert.ok(sagitta <= CHORD_TOLERANCE_M + 1e-12, `sagitta ${sagitta} at chord ${i}`);
  }
  const h = d.centerline_profile.heading_rad;
  assert.ok(Math.abs(h[h.length - 1] - Math.PI / 2) < 1e-12);
  assert.ok(Math.abs(pts[pts.length - 1][0] - R) < 1e-9);
  assert.ok(Math.abs(pts[pts.length - 1][1] - R) < 1e-9);
  assert.ok(d.centerline_profile.curvature_per_m.every((k) => Math.abs(k - 1 / R) < 1e-15));
  assert.ok(d.centerline_profile.source.every((s) => s === 'arc'));
});

test("a clothoid's end heading and curvature are exact", () => {
  const L = 120, k0 = 0, k1 = 1 / 400, h0 = 0.3; // test fixture, not a model value
  const d = densifyAlignment({ x: 0, y: 0, z: 0, heading_rad: h0 }, [
    { kind: 'clothoid', length_m: L, curvature_start_per_m: k0, curvature_end_per_m: k1 }
  ]);
  const p = d.centerline_profile;
  const n = p.s_m.length;
  assert.ok(Math.abs(p.heading_rad[n - 1] - (h0 + (L * (k0 + k1)) / 2)) < 1e-12);
  for (let i = 0; i < n; i += 1) {
    assert.ok(Math.abs(p.curvature_per_m[i] - (k0 + ((k1 - k0) * p.s_m[i]) / L)) < 1e-12);
  }
  assert.ok(p.source.every((s) => s === 'clothoid'));
  // Independent 1e5-step midpoint reference of the end position (E-G1 lateral-error check).
  const N = 1e5;
  const ds = L / N;
  let x = 0, y = 0;
  for (let i = 0; i < N; i += 1) {
    const s = (i + 0.5) * ds;
    const th = h0 + k0 * s + ((k1 - k0) * s * s) / (2 * L);
    x += Math.cos(th) * ds;
    y += Math.sin(th) * ds;
  }
  const end = d.centerline_m[n - 1];
  assert.ok(Math.hypot(end[0] - x, end[1] - y) < 1e-6);
  // Every densified vertex lies on the analytic clothoid.
  let maxLateral = 0;
  for (let i = 0; i < n; i += 1) {
    const sTarget = p.s_m[i];
    const M = 2000;
    let rx = 0, ry = 0;
    const dd = sTarget / M;
    for (let j = 0; j < M; j += 1) {
      const s = (j + 0.5) * dd;
      const th = h0 + k0 * s + ((k1 - k0) * s * s) / (2 * L);
      rx += Math.cos(th) * dd;
      ry += Math.sin(th) * dd;
    }
    maxLateral = Math.max(maxLateral, Math.hypot(d.centerline_m[i][0] - rx, d.centerline_m[i][1] - ry));
  }
  assert.ok(maxLateral < 1e-6, `max point deviation ${maxLateral}`);
});

test('a multi-element alignment is continuous and keeps s strictly increasing', () => {
  const d = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 100 },
    { kind: 'clothoid', length_m: 80, curvature_start_per_m: 0, curvature_end_per_m: -1 / 300 },
    { kind: 'arc', length_m: 150, curvature_per_m: -1 / 300 }
  ]); // test fixture, not a model value
  const s = d.centerline_profile.s_m;
  assert.equal(s[0], 0);
  for (let i = 1; i < s.length; i += 1) assert.ok(s[i] > s[i - 1]);
  assert.equal(s[s.length - 1], 330);
  assert.equal(d.length_m, 330);
  assert.equal(d.centerline_profile.source[0], 'line');
  assert.equal(d.centerline_profile.source[s.length - 1], 'arc');
  const lane = { id: 'multi', ...d };
  validateCenterlineProfile(lane);
});

test("an offset lane's curvature is κ/(1 − κ·d)", () => {
  const k = 0.01, off = 3.5; // test fixture, not a model value
  const d = densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: 100, curvature_per_m: k }], { max_outward_offset_m: off }); // test fixture, not a model value
  const o = offsetAlignment(d, off);
  assert.equal(o.centerline_m.length, d.centerline_m.length);
  for (const kk of o.centerline_profile.curvature_per_m) assert.ok(Math.abs(kk - k / (1 - k * off)) < 1e-12);
  assert.deepEqual(o.centerline_profile.source, d.centerline_profile.source);
  // A left offset on a left curve is nearer the centre: radius 100 - 3.5.
  const cx = 0, cy = 100;
  for (const [x, y] of o.centerline_m) assert.ok(Math.abs(Math.hypot(x - cx, y - cy) - (1 / k - off)) < 1e-9);
  // The offset lane's own arc length is shorter by d times the heading change.
  const sEnd = o.centerline_profile.s_m[o.centerline_profile.s_m.length - 1];
  assert.ok(Math.abs(sEnd - (100 - off * (100 * k))) < 1e-9);
  assert.equal(o.length_m, sEnd);
  // Right offset goes the other way.
  const r = offsetAlignment(d, -off);
  for (const kk of r.centerline_profile.curvature_per_m) assert.ok(Math.abs(kk - k / (1 + k * off)) < 1e-12);
  for (const [x, y] of r.centerline_m) assert.ok(Math.abs(Math.hypot(x - cx, y - cy) - (1 / k + off)) < 1e-9);
  assert.ok(Math.abs(r.length_m - 100 * (1 + off * k)) < 1e-9);
  validateCenterlineProfile({ id: 'r', ...r });
  validateCenterlineProfile({ id: 'o', ...o });
});

test('an offset of a straight line only shifts it sideways', () => {
  const d = densifyAlignment({ x: 5, y: 7, z: 1, heading_rad: Math.PI / 2 }, [{ kind: 'line', length_m: 50 }]); // test fixture, not a model value
  const o = offsetAlignment(d, 3.5); // test fixture, not a model value
  assert.ok(Math.abs(o.centerline_m[0][0] - 1.5) < 1e-12); // left of north is west
  assert.ok(Math.abs(o.centerline_m[0][1] - 7) < 1e-12);
  assert.deepEqual(o.centerline_profile.s_m, d.centerline_profile.s_m);
});

test('an offset that crosses the centre of curvature is rejected', () => {
  const d = densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: 50, curvature_per_m: 0.01 }]); // test fixture, not a model value
  assert.throws(() => offsetAlignment(d, 100), /centre of curvature/);
  assert.throws(() => offsetAlignment(d, 120), /centre of curvature/);
});

test('a profile array of the wrong length is rejected', () => {
  const d = densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: 100, curvature_per_m: 0.01 }]); // test fixture, not a model value
  const mk = () => ({ id: 'L1', centerline_m: structuredClone(d.centerline_m), centerline_profile: structuredClone(d.centerline_profile) });
  validateCenterlineProfile(mk());
  // test fixture, not a model value: the cases below corrupt one field each
  const msg = { message: 'Invalid centerline profile: L1' };
  let lane = mk();
  lane.centerline_profile.curvature_per_m.pop();
  assert.throws(() => validateCenterlineProfile(lane), { message: 'Invalid centerline profile: L1' });
  lane = mk();
  lane.centerline_profile.curvature_per_m[1] = NaN;
  assert.throws(() => validateCenterlineProfile(lane), msg);
  lane = mk();
  lane.centerline_profile.source[0] = 'spiral';
  assert.throws(() => validateCenterlineProfile(lane), msg);
  lane = mk();
  lane.centerline_profile.s_m[1] = 0; // not strictly increasing
  assert.throws(() => validateCenterlineProfile(lane), msg);
  lane = mk();
  lane.centerline_profile.s_m[0] = 1; // does not start at 0
  assert.throws(() => validateCenterlineProfile(lane), msg);
  lane = mk();
  lane.centerline_profile.superelevation = [0]; // wrong length when not null
  assert.throws(() => validateCenterlineProfile(lane), msg);
  lane = mk();
  lane.centerline_profile.grade_pct = new Array(d.centerline_m.length).fill(Infinity);
  assert.throws(() => validateCenterlineProfile(lane), msg);
  lane = mk();
  delete lane.centerline_profile;
  assert.throws(() => validateCenterlineProfile(lane), msg);
});

test('superelevation and grade arrays are per point and may be null', () => {
  const d = densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: 100, curvature_per_m: 0.005 }], {
    grade_pct: () => 2,
    superelevation: (s) => 0.0001 * s
  }); // test fixture, not a model value
  const p = d.centerline_profile;
  assert.equal(p.grade_pct.length, d.centerline_m.length);
  assert.ok(p.grade_pct.every((g) => g === 2));
  assert.equal(p.superelevation.length, d.centerline_m.length);
  assert.ok(Math.abs(p.superelevation[p.superelevation.length - 1] - 0.01) < 1e-12);
  validateCenterlineProfile({ id: 's', ...d });
  const o = offsetAlignment(d, 3.5);
  assert.deepEqual(o.centerline_profile.superelevation, p.superelevation);
  assert.deepEqual(o.centerline_profile.grade_pct, p.grade_pct);
});

test('grade integrates into z', () => {
  const d = densifyAlignment({ x: 0, y: 0, z: 0, heading_rad: 0 }, [{ kind: 'line', length_m: 500 }], { grade_pct: () => 4 }); // test fixture, not a model value
  assert.ok(Math.abs(d.centerline_m[d.centerline_m.length - 1][2] - 20) < 1e-9);
  // Starting z is kept, and a varying grade integrates exactly for a linear grade.
  const e = densifyAlignment({ x: 0, y: 0, z: 10, heading_rad: 0 }, [{ kind: 'line', length_m: 100 }], { grade_pct: (s) => s / 10 }); // test fixture, not a model value
  assert.ok(Math.abs(e.centerline_m[1][2] - (10 + (100 * 100) / 10 / 2 / 100)) < 1e-9);
});

test('bad element input is rejected', () => {
  // test fixture, not a model value: every number below is a deliberately bad or arbitrary input
  assert.throws(() => densifyAlignment(ORIGIN, [{ kind: 'line', length_m: 0 }]), /length/i);
  assert.throws(() => densifyAlignment(ORIGIN, [{ kind: 'line', length_m: NaN }]), /length/i);
  assert.throws(() => densifyAlignment(ORIGIN, [{ kind: 'spiral', length_m: 10 }]), /kind/i);
  assert.throws(() => densifyAlignment(ORIGIN, [{ kind: 'arc', length_m: 10 }]), /curvature/i);
  assert.throws(() => densifyAlignment(ORIGIN, []), /element/i);
});

// ---- fix round 1 (rulings F0-T3a, F0-T3b, I2, minors) ----

test('boundary points carry the outgoing element and the incoming curvature (M1)', () => {
  const d = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 100 },
    { kind: 'arc', length_m: 100, curvature_per_m: 0.01 }
  ]); // test fixture, not a model value
  const p = d.centerline_profile;
  const b = p.s_m.indexOf(100);
  assert.ok(b > 0);
  assert.equal(p.source[b - 1], 'line');
  assert.equal(p.source[b], 'arc');
  assert.equal(p.curvature_per_m[b - 1], 0);
  assert.equal(p.curvature_per_m[b], 0.01);
  assert.equal(p.curvature_in_per_m[b], 0); // approaching from the line
  assert.equal(p.curvature_in_per_m[b + 1], 0.01);
});

test('engineStations equals the engine route stations', () => {
  const d = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 100 },
    { kind: 'clothoid', length_m: 60, curvature_start_per_m: 0, curvature_end_per_m: 1 / 150 },
    { kind: 'arc', length_m: 120, curvature_per_m: 1 / 150 },
    { kind: 'line', length_m: 80 }
  ], { grade_pct: (s) => 2 + s / 200 }); // test fixture, not a model value
  const lane = { id: 'probe', centerline_m: d.centerline_m, successors: [] };
  const route = compileRoutes({ lanes: [lane], movements: [] })(['probe']);
  const spans = route.parts[0].segment.spans;
  const st = engineStations(d);
  assert.equal(st.length, d.centerline_m.length);
  assert.equal(st[0], 0);
  assert.ok(Math.abs(st[st.length - 1] - route.length) < 1e-9);
  for (let i = 1; i < st.length; i += 1) assert.ok(Math.abs(st[i] - spans[i - 1].end) < 1e-9, `station ${i}`);
  assert.deepEqual(engineStations(d.centerline_m), st);
  // The analytic s_m is a different metric (horizontal arc length), so it must not be used for the engine.
  assert.ok(Math.abs(d.centerline_profile.s_m[st.length - 1] - st[st.length - 1]) > 1e-3);
});

test('stations from engineStations align a zone downstream of a curve; s_m does not', () => {
  const ref = densifyAlignment(ORIGIN, [
    { kind: 'line', length_m: 100 },
    { kind: 'arc', length_m: 150, curvature_per_m: 1 / 300 },
    { kind: 'line', length_m: 300 }
  ], { max_outward_offset_m: 3.5 }); // test fixture, not a model value
  const off = offsetAlignment(ref, -3.5); // test fixture, not a model value
  const eR = engineStations(ref), eO = engineStations(off);
  const n = ref.centerline_m.length;
  const dir = ref.centerline_m[n - 1].map((v, k) => v - ref.centerline_m[n - 2][k]);
  const norm = Math.hypot(...dir);
  const axis = dir.map((v) => v / norm);
  const lateralDot = (sRef, sOff) => {
    const a = pointAtStation(ref.centerline_m, eR, sRef);
    const b = pointAtStation(off.centerline_m, eO, sOff);
    return Math.abs(b.reduce((acc, v, k) => acc + (v - a[k]) * axis[k], 0));
  };
  const station = 400; // on the trailing line, test fixture, not a model value
  assert.ok(lateralDot(station, mapStation(eR, eO, station)) < 1e-7);
  // The same mapping through s_m (what the plan said before this ruling) is out of the corridor's 1e-7 gate.
  const sOff = mapStation(ref.centerline_profile.s_m, off.centerline_profile.s_m, station);
  assert.ok(lateralDot(station, sOff) > 1e-6);
});

test('R12 binds offset lanes: every lane offset within max_outward_offset_m stays within the chord tolerance', () => {
  // test fixture, not a model value: tight curves and outward offsets of one lane width and of 11 m.
  const cases = [
    { name: 'arc R=30', k0: 1 / 30, k1: 1 / 30, L: Math.PI * 30 },
    { name: 'clothoid 0 to 1/30', k0: 0, k1: 1 / 30, L: 50 },
    { name: 'S-clothoid', k0: -1 / 25, k1: 1 / 25, L: 80 }
  ];
  for (const c of cases) {
    const el = c.k0 === c.k1 ? { kind: 'arc', length_m: c.L, curvature_per_m: c.k0 }
      : { kind: 'clothoid', length_m: c.L, curvature_start_per_m: c.k0, curvature_end_per_m: c.k1 };
    const ref = densifyAlignment(ORIGIN, [el], { max_outward_offset_m: 11 });
    for (const dd of [0, 3.5, -3.5, -11, 11]) {
      if (c.k0 === -c.k1 && Math.abs(dd) > 0 && 1 - Math.abs(c.k0) * Math.abs(dd) <= 0) continue;
      let o;
      try { o = offsetAlignment(ref, dd); } catch (e) {
        assert.match(e.message, /centre of curvature/, `${c.name} d=${dd}`);
        continue;
      }
      const dev = maxChordDeviation(o.centerline_m, analyticCurve({ ...c, d: dd }));
      assert.ok(dev <= CHORD_TOLERANCE_M + 1e-9, `${c.name} d=${dd}: ${dev}`);
    }
  }
  // The tight clothoid on the reference itself (M3).
  const ref = densifyAlignment(ORIGIN, [{ kind: 'clothoid', length_m: 50, curvature_start_per_m: 0, curvature_end_per_m: 1 / 30 }]);
  assert.ok(maxChordDeviation(ref.centerline_m, analyticCurve({ k0: 0, k1: 1 / 30, L: 50 })) <= CHORD_TOLERANCE_M + 1e-9);
});

test('an outward offset beyond max_outward_offset_m is rejected; inward and straight offsets are not', () => {
  const arc = [{ kind: 'arc', length_m: 100, curvature_per_m: 0.02 }]; // test fixture, not a model value
  const plain = densifyAlignment(ORIGIN, arc);
  assert.equal(plain.centerline_profile.max_outward_offset_m, 0);
  assert.throws(() => offsetAlignment(plain, -3.5), /max_outward_offset_m/);
  offsetAlignment(plain, 3.5); // inward is fine
  const wide = densifyAlignment(ORIGIN, arc, { max_outward_offset_m: 3.5 });
  offsetAlignment(wide, -3.5);
  assert.throws(() => offsetAlignment(wide, -11), /max_outward_offset_m/);
  assert.ok(wide.centerline_m.length > plain.centerline_m.length);
  const line = densifyAlignment(ORIGIN, [{ kind: 'line', length_m: 100 }]);
  offsetAlignment(line, -11);
  assert.throws(() => densifyAlignment(ORIGIN, arc, { max_outward_offset_m: -1 }), /max_outward_offset_m/);
});

test('an offset past the centre of curvature at a clothoid end is rejected (I2)', () => {
  const d = densifyAlignment(ORIGIN, [
    { kind: 'clothoid', length_m: 50, curvature_start_per_m: 0, curvature_end_per_m: 0.01 },
    { kind: 'line', length_m: 100 }
  ]); // test fixture, not a model value
  assert.throws(() => offsetAlignment(d, 110), /centre of curvature/);
  assert.throws(() => offsetAlignment(d, 100), /centre of curvature/);
  const ok = offsetAlignment(d, 90); // test fixture, not a model value
  validateCenterlineProfile({ id: 'ok', ...ok });
});

test('a clothoid offset has s = L - d*L*(k0+k1)/2 and the offset position is exact', () => {
  const L = 100, k0 = 0, k1 = 0.01, dd = 5; // test fixture, not a model value
  const d = densifyAlignment(ORIGIN, [{ kind: 'clothoid', length_m: L, curvature_start_per_m: k0, curvature_end_per_m: k1 }]);
  const o = offsetAlignment(d, dd);
  assert.ok(Math.abs(o.length_m - (L - (dd * L * (k0 + k1)) / 2)) < 1e-9);
  const ref = analyticCurve({ k0, k1, L, d: dd, n: 1e5 });
  const end = o.centerline_m[o.centerline_m.length - 1];
  assert.ok(Math.hypot(end[0] - ref[ref.length - 1][0], end[1] - ref[ref.length - 1][1]) < 1e-6);
});

test('two successive outward offsets spend the densification budget (M7)', () => {
  const arc = [{ kind: 'arc', length_m: 100, curvature_per_m: 1 / 30 }]; // test fixture, not a model value
  const ref = densifyAlignment(ORIGIN, arc, { max_outward_offset_m: 7 }); // test fixture, not a model value
  const first = offsetAlignment(ref, -7); // outward on a left curve; uses the whole budget
  assert.equal(first.centerline_profile.max_outward_offset_m, 0);
  assert.throws(() => offsetAlignment(first, -7), /max_outward_offset_m/);
  // A partial outward offset leaves the remainder; an inward offset leaves the budget unchanged.
  const part = offsetAlignment(ref, -3);
  assert.equal(part.centerline_profile.max_outward_offset_m, 4);
  assert.equal(offsetAlignment(ref, 3).centerline_profile.max_outward_offset_m, 7);
  // A straight offset is never outward and keeps the budget.
  const line = densifyAlignment(ORIGIN, [{ kind: 'line', length_m: 100 }], { max_outward_offset_m: 7 }); // test fixture, not a model value
  assert.equal(offsetAlignment(line, -3).centerline_profile.max_outward_offset_m, 7);
});
