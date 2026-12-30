// A pitched roof over any simple outline. Every edge that slopes moves inward at one speed while it rises, every gable or
// party wall stays upright; where two edges meet is a ridge, hip or valley (a straight skeleton, by simulation).
const EPS = 1e-3, PARALLEL = 0.02, MOST_CORNERS = 40, SLIVER_M = 0.6;

const size = points => points.reduce((sum, p, i) => { const q = points[(i + 1) % points.length]; return sum + p[0] * q[1] - q[0] * p[1]; }, 0) / 2;

// How the corner between two edges with inward normals m, n and speeds s, r moves; null where that is not defined.
function speedOf(m, s, n, r) {
  const det = m[0] * n[1] - m[1] * n[0];
  if (Math.abs(det) < PARALLEL) return m[0] * n[0] + m[1] * n[1] > 0 && s === r ? [n[0] * r, n[1] * r] : null;
  return [(s * n[1] - r * m[1]) / det, (r * m[0] - s * n[0]) / det];
}

// ring: counter-clockwise; slopes[i]: whether the roof slopes up from edge i (false: a gable or party wall). pitch: rise over
// run; most: the highest rise, over which the top is flat.
// -> { rise, planes: [{ edge, points }], uprights: [{ edge, points }], flats: [ring] } with points [x, y, z over the eave], or
// null where the outline is not one this can do.
export function roofOver(ring, slopes, { pitch, most = Infinity }) {
  const n = ring.length;
  if (n < 3 || n > MOST_CORNERS || !slopes.some(Boolean)) return null;
  const normals = ring.map((a, i) => { const b = ring[(i + 1) % n], l = Math.hypot(b[0] - a[0], b[1] - a[1]); return l > EPS ? [(a[1] - b[1]) / l, (b[0] - a[0]) / l] : null; });
  if (normals.includes(null)) return null;
  const speed = slopes.map(s => s ? 1 : 0);
  // Two edges of one straight wall rise alike, or their corner could not move.
  for (let turn = 0; turn < 2; turn++) for (let i = 0; i < n; i++) {
    const j = (i + 1) % n;
    if (normals[i][0] * normals[j][0] + normals[i][1] * normals[j][1] > 0 && Math.abs(normals[i][0] * normals[j][1] - normals[i][1] * normals[j][0]) < PARALLEL)
      speed[i] = speed[j] = Math.max(speed[i], speed[j]);
  }
  const planes = [], uprights = [], flats = [], end = most / pitch;
  let loops = [{ points: ring.map(p => [p[0], p[1]]), edges: ring.map((_, i) => i) }], run = 0;
  for (let step = 0; loops.length; step++) {
    if (step > 4 * MOST_CORNERS) return null;
    let next = end - run;
    const closed = new Set(); // slivers between two walls that are all but parallel: closed level, as the ridge
    for (const loop of loops) {
      const { points, edges } = loop, count = points.length;
      loop.moves = [];
      for (let k = 0; k < count; k++) {
        const before = edges[(k + count - 1) % count], own = edges[k];
        let v = speedOf(normals[before], speed[before], normals[own], speed[own]);
        if (!v && normals[before][0] * normals[own][0] + normals[before][1] * normals[own][1] > 0) { speed[before] = speed[own] = 1; v = normals[own]; }
        if (!v) {
          const longest = Math.max(...points.map((p, i) => Math.hypot(points[(i + 1) % count][0] - p[0], points[(i + 1) % count][1] - p[1])));
          if (size(points) > SLIVER_M * longest) return null;
          closed.add(loop);
          break;
        }
        loop.moves.push(v);
      }
      if (closed.has(loop)) continue;
      for (let k = 0; k < count; k++) {
        const j = (k + 1) % count, p = points[k], q = points[j], v = loop.moves[k], w = loop.moves[j], m = normals[edges[k]], u = [m[1], -m[0]];
        const shrink = -((w[0] - v[0]) * u[0] + (w[1] - v[1]) * u[1]);
        if (shrink > 1e-9) next = Math.min(next, Math.max(0, ((q[0] - p[0]) * u[0] + (q[1] - p[1]) * u[1]) / shrink));
        const before = normals[edges[(k + count - 1) % count]];
        if (before[0] * m[1] - before[1] * m[0] >= -PARALLEL) continue; // only an inward corner can run into another wall
        for (let e = 0; e < count; e++) {
          if (e === k || e === (k + count - 1) % count) continue;
          const f = (e + 1) % count, a = points[e], b = points[f], o = normals[edges[e]], along = [o[1], -o[0]];
          const off = (p[0] - a[0]) * o[0] + (p[1] - a[1]) * o[1], rate = speed[edges[e]] - (v[0] * o[0] + v[1] * o[1]);
          if (off < -EPS || rate < 1e-9) continue;
          const t = Math.max(0, off) / rate;
          if (t >= next) continue;
          const s = x => x[0] * along[0] + x[1] * along[1], here = s(p) + s(v) * t;
          if (here > s(a) + s(loop.moves[e]) * t - EPS && here < s(b) + s(loop.moves[f]) * t + EPS) next = t;
        }
      }
    }
    for (const loop of closed) flats.push(loop.points.map(p => [...p, run * pitch]));
    loops = loops.filter(loop => !closed.has(loop));
    if (!loops.length) break;
    const to = run + next, z0 = run * pitch, z1 = to * pitch, after = [];
    for (const { points, edges, moves } of loops) {
      const moved = points.map((p, k) => [p[0] + moves[k][0] * next, p[1] + moves[k][1] * next]);
      if (next > 1e-6) points.forEach((p, k) => {
        const j = (k + 1) % points.length;
        (speed[edges[k]] ? planes : uprights).push({ edge: edges[k], points: [[...p, z0], [...points[j], z0], [...moved[j], z1], [...moved[k], z1]] });
      });
      after.push({ points: moved, edges });
    }
    run = to;
    const done = run >= end - 1e-6;
    loops = [];
    while (after.length) {
      const loop = after.pop();
      for (let k = 0; k < loop.points.length && loop.points.length > 2;) {
        const { points, edges } = loop, count = points.length, before = (k + count - 1) % count, p = points[k], a = points[before], b = points[(k + 1) % count];
        const m = normals[edges[before]], o = normals[edges[k]], long = Math.hypot(b[0] - p[0], b[1] - p[1]), back = Math.hypot(a[0] - p[0], a[1] - p[1]);
        // A wall that has shrunk to nothing, or a wing that has closed to its ridge line, leaves the loop.
        const closed = m[0] * o[0] + m[1] * o[1] < 0 && Math.abs(m[0] * o[1] - m[1] * o[0]) < PARALLEL;
        const gone = (b[0] - p[0]) * o[1] - (b[1] - p[1]) * o[0] < 2 * EPS && long < SLIVER_M; // or has just turned over
        if (gone || closed) {
          if (size([a, p, b]) > 0.01) flats.push([[...a, z1], [...p, z1], [...b, z1]]); // what is left of it lies level, as the ridge
          if (!gone && back < long) edges[before] = edges[k]; // the shorter of the two walls goes
          points.splice(k, 1);
          edges.splice(k, 1);
          k = 0;
        } else k++;
      }
      const { points, edges } = loop, count = points.length;
      if (count < 3 || size(points) < 0.02) continue;
      let cut = null;
      for (let k = 0; k < count && !cut; k++) for (let e = 0; e < count; e++) {
        if (e === k || e === (k + count - 1) % count) continue;
        const a = points[e], b = points[(e + 1) % count], p = points[k], dx = b[0] - a[0], dy = b[1] - a[1], l = Math.hypot(dx, dy);
        const s = ((p[0] - a[0]) * dx + (p[1] - a[1]) * dy) / l, off = Math.abs((p[0] - a[0]) * dy - (p[1] - a[1]) * dx) / l;
        if (off < 2 * EPS && s > -EPS && s < l + EPS) { cut = [k, e]; break; }
      }
      if (!cut) { done ? flats.push(points.map(p => [...p, z1])) : loops.push(loop); continue; }
      const [k, e] = cut, part = (from, to_) => { const out = []; for (let i = from; ; i = (i + 1) % count) { out.push(i); if (i === to_) return out; } };
      const one = part(k, e), two = part((e + 1) % count, (k + count - 1) % count);
      after.push({ points: one.map(i => points[i]), edges: one.map(i => edges[i]) },
        { points: [points[k], ...two.map(i => points[i])], edges: [edges[e], ...two.map(i => edges[i])] });
    }
    if (done) break;
  }
  // Seen from above the pieces must cover the outline once.
  const covered = [...planes.map(({ points }) => points), ...flats].reduce((sum, points) => sum + size(points), 0);
  return Math.abs(covered - size(ring)) < 0.004 * size(ring) ? { rise: run * pitch, planes, uprights, flats } : null;
}
