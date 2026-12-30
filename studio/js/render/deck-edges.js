// Which sides of a raised lane or junction path are outer sides. Lanes of one road at one height are one deck: between
// them there is no parapet and no side face, and a narrow gap is paved.
import { densify, nearestStation, offsetPolyline, polylineLength, poseAlong } from "./geometry.js";

const GAP_M = 1.5;    // as bridge-piers.js counts lanes of one deck (assumed)
const LEVEL_M = 0.8;  // the same
const ALONG = 0.9;    // the same: |cos| of the headings

const lineOf = strip => strip.line ??= densify(strip.center, 2);
// The gap from the point (at the side of strip `own`, heading `yaw`, looking out along n) to a lane or path lying beside
// it at that level and reaching further out; null at an outer side.
function beside(strips, own, [x, y, z], yaw, n) {
  let best = null;
  for (const other of strips) {
    if (other === own) continue;
    const near = nearestStation(lineOf(other), [x, y]);
    if (near.distance > GAP_M + other.width / 2 + 0.2) continue;
    // No wall stands on a road surface, whichever way that road heads.
    const over = nearestStation(lineOf(other), [x + n[0] * 0.1, y + n[1] * 0.1]);
    if (over.distance <= other.width / 2 && Math.abs(poseAlong(lineOf(other), over.s).position[2] - z) <= LEVEL_M) { best = { gap: 0, other }; continue; }
    const pose = poseAlong(lineOf(other), near.s), dx = pose.position[0] - x, dy = pose.position[1] - y;
    if (Math.abs(pose.position[2] - z) > LEVEL_M || Math.abs(Math.cos(pose.yaw - yaw)) < ALONG || Math.abs(dx * Math.cos(yaw) + dy * Math.sin(yaw)) > 1) continue;
    const out = dx * n[0] + dy * n[1], gap = out - other.width / 2;
    if (gap > GAP_M || out + other.width / 2 < 0.1) continue;
    if (best === null || gap < best.gap) best = { gap: Math.max(0, gap), other };
  }
  return best;
}

// The edge of `own` on one side (sign 1 left, -1 right), cut into runs: { points, open: true } where it is an outer side,
// { points, open: false, fill, other } where something lies beside it (fill: the half gap to pave, a polyline or null).
export function edgeRuns(strips, own, edge, sign) {
  const points = densify(edge, 2), runs = [];
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i], length = Math.hypot(b[0] - a[0], b[1] - a[1]);
    if (length < 1e-6) continue;
    const yaw = Math.atan2(b[1] - a[1], b[0] - a[0]), n = [-Math.sin(yaw) * sign, Math.cos(yaw) * sign];
    const found = beside(strips, own, [(a[0] + b[0]) / 2, (a[1] + b[1]) / 2, ((a[2] ?? 0) + (b[2] ?? 0)) / 2], yaw, n);
    let run = runs.at(-1);
    if (!run || run.open !== !found || run.points.at(-1) !== a) runs.push(run = { points: [a], open: !found, gaps: [], others: new Set() });
    run.points.push(b);
    if (found) { run.gaps.push(found.gap); run.others.add(found.other); }
  }
  // An outer side all along keeps the edge as it was.
  if (runs.length === 1 && runs[0].open) return [{ points: edge, open: true }];
  for (const run of runs) {
    if (run.open || !run.gaps.some(gap => gap > 0.02)) continue;
    const half = Math.max(...run.gaps) / 2 + 0.01;
    run.fill = offsetPolyline(run.points, sign * half, 0).left;
  }
  return runs;
}

// Whether an end of `own` (at the start or the end of its line) goes on as another of `strips`.
export function goesOn(strips, own, atEnd) {
  const line = own.center, length = polylineLength(line), pose = poseAlong(line, atEnd ? length : 0), step = atEnd ? 0.6 : -0.6;
  const x = pose.position[0] + Math.cos(pose.yaw) * step, y = pose.position[1] + Math.sin(pose.yaw) * step;
  return strips.some(other => {
    if (other === own) return false;
    const near = nearestStation(lineOf(other), [x, y]);
    return near.distance <= other.width / 2 && Math.abs(poseAlong(lineOf(other), near.s).position[2] - pose.position[2]) <= LEVEL_M;
  });
}
